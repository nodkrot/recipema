import { useMemo, useState, useRef } from "react";
import { indexRecipes, searchRecipes } from "./searchRecipes.js";

export default function useSearchRecipes(initRecipes) {
  const [recipes, setRecipes] = useState(initRecipes);
  const [query, setQuery] = useState("");
  const searchTimeoutRef = useRef(null);

  const index = useMemo(() => indexRecipes(recipes), [recipes]);
  const results = useMemo(
    () => (query ? searchRecipes(index, query) : recipes),
    [index, query, recipes]
  );

  function handleSearch(e) {
    const value = e.target.value.trim();

    clearTimeout(searchTimeoutRef.current);
    searchTimeoutRef.current = setTimeout(() => setQuery(value), 200);
  }

  return [results, handleSearch, setRecipes];
}
