import React, { useState, useEffect, useContext, useRef } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import uniqueId from "lodash/uniqueId";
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

// Files in storage that a gallery uses: the photos and the originals of cropped ones
function getGalleryFiles(gallery) {
  return (gallery || []).flatMap((image) => [image, image.original]).filter(Boolean);
}

async function deleteUnusedImages(previousGallery, gallery) {
  const usedNames = new Set(getGalleryFiles(gallery).map((image) => image.name));
  const unused = getGalleryFiles(previousGallery).filter((image) => !usedNames.has(image.name));

  const deletions = await Promise.allSettled(unused.map(deleteImage));
  deletions
    .filter(({ status }) => status === "rejected")
    .forEach(({ reason }) => console.error("Unable to delete image:", reason));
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
  // Latest valid form values: { recipeId, values }
  const pendingChangesRef = useRef(null);
  const currentRecipeIdRef = useRef(null);
  // Galleries as last loaded or saved, by recipe id
  const savedGalleriesRef = useRef({});
  // Upload of each picked or cropped `File`, so that no save uploads it twice
  const uploadsRef = useRef(new WeakMap());
  // Auto-saves run one at a time, and saving the form waits for them
  const autoSaveQueueRef = useRef(Promise.resolve());

  function showRecipe(recipe) {
    currentRecipeIdRef.current = recipe?.id ?? null;
    if (recipe) savedGalleriesRef.current[recipe.id] = recipe.gallery;
    setCurrentRecipe(recipe);
  }

  // Returns the image as it is stored in the recipe, uploading its file first if it is new
  function uploadImage(image) {
    if (!image.originFileObj) return image;

    const uploads = uploadsRef.current;
    if (!uploads.has(image.originFileObj)) {
      const upload = (async () => {
        const [savedImage, original] = await Promise.all([
          compressImage(image).then(createImage),
          image.original && uploadImage(image.original)
        ]);
        return original ? { ...savedImage, original } : savedImage;
      })();
      upload.catch(() => uploads.delete(image.originFileObj));
      uploads.set(image.originFileObj, upload);
    }

    return uploads.get(image.originFileObj);
  }

  useEffect(() => {
    if (recipeId) {
      getRecipeById(recipeId)
        .then((fetchedRecipe) => showRecipe(fetchedRecipe))
        .catch((err) => console.log("Unable to fetch recipe with id", err));
    } else {
      showRecipe(null);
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
    await autoSaveQueueRef.current;

    try {
      // Upload new images in place so the gallery keeps the order chosen in the form
      const finalGallery = await Promise.all(recipeForm.gallery.map(uploadImage));
      // Update `recipeForm` with new gallery since it was uploaded
      const finalRecipeForm = Object.assign({}, recipeForm, {
        gallery: finalGallery
      });

      let recipe = null;
      let updatedRecipes = null;

      if (currentRecipe) {
        const previousGallery = savedGalleriesRef.current[currentRecipe.id];
        recipe = await updateRecipe(currentRecipe.id, finalRecipeForm);
        // Only once the recipe no longer uses them, so a failed upload can't lose a photo
        await deleteUnusedImages(previousGallery, finalGallery);
        updatedRecipes = recipes.map((item) => (item.id === recipe.id ? recipe : item));
        message.success(messages.notification_successfully_updated);
      } else {
        recipe = await createRecipe(finalRecipeForm);
        updatedRecipes = [recipe, ...recipes];
        message.success(messages.notification_successfully_created);
      }

      goToDashboard(recipe.id);
      showRecipe(recipe);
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
  async function performAutoSave(recipeId, initialValues) {
    setIsAutoSaving(true);

    try {
      const uploads = await Promise.allSettled(initialValues.gallery.map(uploadImage));
      const uploadedImages = new Map(
        initialValues.gallery.map((image, i) => [image.uid, uploads[i].value])
      );

      // Uploading takes a while, so save what is in the form now. Photos that aren't uploaded stay
      // as they were in the recipe: they either failed or were added since and get their own save.
      const pending = pendingChangesRef.current;
      const recipeForm = pending?.recipeId === recipeId ? pending.values : initialValues;
      const finalGallery = recipeForm.gallery
        .map((image) =>
          image.originFileObj ? uploadedImages.get(image.uid) || image.savedImage : image
        )
        .filter(Boolean);
      const finalRecipeForm = Object.assign({}, recipeForm, {
        gallery: finalGallery
      });

      const previousGallery = savedGalleriesRef.current[recipeId];
      const recipe = await updateRecipe(recipeId, finalRecipeForm);
      savedGalleriesRef.current[recipeId] = finalGallery;

      if (uploads.some(({ status }) => status === "rejected")) {
        message.error({ key: "gallery-upload", content: messages.gallery_upload_error });
      }
      // A photo that isn't uploaded yet may still need a file that the recipe doesn't use now
      if (recipeForm.gallery.every((i) => !i.originFileObj || uploadedImages.get(i.uid))) {
        await deleteUnusedImages(previousGallery, finalGallery);
      }

      // Another recipe may have been opened in the meantime
      if (currentRecipeIdRef.current === recipeId) showRecipe(recipe);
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
    debounce((recipeId, recipeForm) => {
      autoSaveQueueRef.current = autoSaveQueueRef.current.then(() =>
        performAutoSave(recipeId, recipeForm)
      );
    }, 1000)
  ).current;

  // Handle form changes
  function handleFormChange(recipeForm, isValid) {
    // Only auto-save for existing recipes
    if (!currentRecipe) {
      return;
    }

    // Only trigger auto-save if form is valid
    if (isValid) {
      pendingChangesRef.current = { recipeId: currentRecipe.id, values: recipeForm };
      debouncedAutoSave(currentRecipe.id, recipeForm);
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
      await Promise.all([
        ...getGalleryFiles(recipe.gallery).map(deleteImage),
        deleteRecipe(recipe.id)
      ]);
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
