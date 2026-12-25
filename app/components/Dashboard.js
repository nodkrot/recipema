import React, { useState, useEffect, useContext, useRef } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import uniqueId from "lodash/uniqueId";
import differenceWith from "lodash/differenceWith";
import debounce from "lodash/debounce";
import Row from "antd/es/row";
import Col from "antd/es/col";
import Button from "antd/es/button";
import Modal from "antd/es/modal";
import message from "antd/es/message";
import { HomeOutlined, LogoutOutlined, EyeOutlined } from "@ant-design/icons";
import imageCompression from "browser-image-compression";
import { signOut } from "firebase/auth";
import Header from "./Header.js";
import Footer from "./Footer.js";
import RecipeForm from "./RecipeForm.js";
import RecipeList from "./RecipeList.js";
import {
  auth,
  createImage,
  deleteImage,
  getRecipes,
  getRecipeById,
  createRecipe,
  updateRecipe,
  deleteRecipe
} from "../utilities/firebase.js";
import { Context } from "../utilities/store.js";
import Messages from "../messages.json";
import "./Dashboard.css";
import { Flex } from "antd";

const messages = Messages["ru_RU"];

function extractRawIngredients(recipes) {
  const set = new Set();
  recipes.forEach((recipe) => recipe.ingredients?.forEach((a) => set.add(a.name)));
  return [...set];
}

function extractAllTags(recipes) {
  const set = new Set();
  recipes.forEach((recipe) => (recipe.tags || []).forEach((tag) => set.add(tag)));
  return [...set];
}

async function compressImage(image) {
  const imageFile = image.originFileObj;
  const compressedFile = await imageCompression(imageFile, {
    maxSizeMB: 1,
    maxWidthOrHeight: 1920
  });

  return { ...image, originFileObj: compressedFile };
}

export default function Dashboard() {
  const { recipeId } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [, dispatch] = useContext(Context);
  const [currentRecipe, setCurrentRecipe] = useState(null);
  const [newRecipeId, setNewRecipeId] = useState(uniqueId());
  const [recipes, setRecipes] = useState([]);
  const [rawIngredients, setRawIngredients] = useState([]);
  const [isSaving, setIsSaving] = useState(false);
  const [isFetching, setIsFetching] = useState(false);
  const [isAutoSaving, setIsAutoSaving] = useState(false);
  const [lastAutoSaved, setLastAutoSaved] = useState(null);
  const pendingChangesRef = useRef(null);

  useEffect(() => {
    if (recipeId) {
      getRecipeById(recipeId)
        .then((fetchedRecipe) => setCurrentRecipe(fetchedRecipe))
        .catch((err) => console.log("Unable to fetch recipe with id", err));
    } else {
      setCurrentRecipe(null);
    }

    scrollTo(0, 0);
  }, [recipeId]);

  useEffect(() => {
    fetchRecipes();
  }, []);

  async function fetchRecipes() {
    setIsFetching(true);

    try {
      const recipes = await getRecipes();

      setRecipes(recipes);
      setRawIngredients(extractRawIngredients(recipes));
    } catch (err) {
      message.error(messages.notification_failure);
    } finally {
      setIsFetching(false);
    }
  }

  async function handleSubmit(recipeForm) {
    setIsSaving(true);
    // A pending auto-save would overwrite the gallery without the photos uploaded here
    debouncedAutoSave.cancel();

    const originalImages = currentRecipe ? currentRecipe.gallery : [];
    const oldImages = recipeForm.gallery.filter((image) => !image.originFileObj);
    const deletedImages = differenceWith(originalImages, oldImages, (a, b) => a.uid === b.uid);

    try {
      // Upload new images in place so the gallery keeps the order chosen in the form
      const finalGallery = await Promise.all(
        recipeForm.gallery.map(async (image) =>
          image.originFileObj ? createImage(await compressImage(image)) : image
        )
      );
      // Update `recipeForm` with new gallery since it was uploaded
      const finalRecipeForm = Object.assign({}, recipeForm, {
        gallery: finalGallery
      });

      let recipe = null;
      let updatedRecipes = null;

      if (currentRecipe) {
        recipe = await updateRecipe(currentRecipe.id, finalRecipeForm);
        updatedRecipes = recipes.map((item) => (item.id === recipe.id ? recipe : item));
        message.success(messages.notification_successfully_updated);
      } else {
        recipe = await createRecipe(finalRecipeForm);
        updatedRecipes = [recipe, ...recipes];
        message.success(messages.notification_successfully_created);
      }

      // Only once the recipe no longer uses them, so a failed upload can't lose a photo
      const deletions = await Promise.allSettled(deletedImages.map(deleteImage));
      deletions
        .filter(({ status }) => status === "rejected")
        .forEach(({ reason }) => console.error("Unable to delete image:", reason));

      goToDashboard(recipe.id);
      setCurrentRecipe(recipe);
      setRecipes(updatedRecipes);
      queryClient.invalidateQueries({ queryKey: ["recipe", recipe.id] });
      queryClient.invalidateQueries({ queryKey: ["recipes"] });
    } catch (err) {
      console.error("Error submitting recipe:", err);
      message.error(messages.notification_failure);
    } finally {
      setIsSaving(false);
    }
  }

  // Auto-save function for existing recipes
  async function performAutoSave(recipeForm, recipeId, currentRecipes) {
    setIsAutoSaving(true);

    try {
      // For auto-save, we don't process new images to avoid excessive uploads
      // We only save the gallery references that already exist. A saved photo with a new crop
      // stays as it was until the crop is uploaded.
      const existingGallery = recipeForm.gallery
        .map((image) => (image.originFileObj ? image.savedImage : image))
        .filter(Boolean);

      const finalRecipeForm = Object.assign({}, recipeForm, {
        gallery: existingGallery
      });

      const recipe = await updateRecipe(recipeId, finalRecipeForm);

      setCurrentRecipe(recipe);
      setRecipes((prevRecipes) =>
        prevRecipes.map((item) => (item.id === recipe.id ? recipe : item))
      );
      setLastAutoSaved(new Date());
      queryClient.invalidateQueries({ queryKey: ["recipe", recipe.id] });
      queryClient.invalidateQueries({ queryKey: ["recipes"] });
    } catch (err) {
      console.error("Auto-save failed:", err);
      // Don't show error message for auto-save failures to avoid interrupting the user
    } finally {
      setIsAutoSaving(false);
    }
  }

  const debouncedAutoSave = useRef(
    debounce((recipeForm, recipeId, currentRecipes) => {
      performAutoSave(recipeForm, recipeId, currentRecipes);
    }, 1000)
  ).current;

  // Handle form changes
  function handleFormChange(recipeForm, isValid) {
    // Only auto-save for existing recipes
    if (!currentRecipe) {
      return;
    }

    // Store pending changes
    pendingChangesRef.current = recipeForm;

    // Only trigger auto-save if form is valid
    if (isValid) {
      debouncedAutoSave(recipeForm, currentRecipe.id, recipes);
    }
  }

  function handleSignOut() {
    Modal.confirm({
      title: messages.modal_logout_title,
      onOk: async () => {
        try {
          await signOut(auth);
          localStorage.removeItem("userId");
          dispatch({ type: "SET_GUEST_USER" });
          navigate("/login");
        } catch (err) {
          message.error(messages.notification_failure);
        }
      }
    });
  }

  async function handleRemove(recipe) {
    try {
      await Promise.all([...(recipe.gallery || []).map(deleteImage), deleteRecipe(recipe.id)]);
      const updatedRecipes = recipes.filter((item) => item.id !== recipe.id);

      goToDashboard();
      setRecipes(updatedRecipes);
      message.success(messages.notification_successfully_deleted);
    } catch (err) {
      message.error(messages.notification_failure);
    }
  }

  function handleEdit(recipe) {
    goToDashboard(recipe.id);
  }

  function handleNew() {
    Modal.confirm({
      title: messages.modal_new_recipe_title,
      onOk: () => {
        goToDashboard();
        setNewRecipeId(uniqueId());
      }
    });
  }

  function goToDashboard(id) {
    if (!id) {
      navigate("/dashboard");
    } else {
      navigate(`/dashboard/${id}`);
    }
  }

  function handlePreview() {
    navigate(`/recipe/${currentRecipe.id}`);
  }

  function handleHome() {
    navigate("/");
  }

  return (
    <div className="dashboard">
      <Header path="/dashboard">
        <Flex align="center" justify="end" gap={12}>
          {currentRecipe && (
            <Button shape="circle" icon={<EyeOutlined />} size="large" onClick={handlePreview} />
          )}
          <Button shape="circle" icon={<HomeOutlined />} size="large" onClick={handleHome} />
          <Button
            shape="circle"
            danger
            icon={<LogoutOutlined />}
            size="large"
            onClick={handleSignOut}
          />
        </Flex>
      </Header>
      <div className="dashboard__content">
        <Row justify="center" gutter={16}>
          <Col xs={24} sm={14}>
            <RecipeForm
              key={currentRecipe ? currentRecipe.id : newRecipeId}
              recipe={currentRecipe}
              recipes={recipes}
              ingredientList={rawIngredients}
              tagList={extractAllTags(recipes)}
              onSubmit={handleSubmit}
              onChange={handleFormChange}
              isLoading={isSaving}
              isAutoSaving={isAutoSaving}
              lastAutoSaved={lastAutoSaved}
            />
          </Col>
          <Col xs={24} sm={10}>
            <div className="dashboard__list-panel">
              <h1 className="dashboard__title">
                {messages.app_list_title}
                <Button
                  type="primary"
                  size="large"
                  onClick={handleNew}
                >
                  {messages.app_new_recipe_button}
                </Button>
              </h1>
              <RecipeList
                recipes={recipes}
                isLoading={isFetching}
                selectedId={currentRecipe?.id}
                onEdit={handleEdit}
                onRemove={handleRemove}
              />
            </div>
          </Col>
        </Row>
      </div>
      <Footer />
    </div>
  );
}
