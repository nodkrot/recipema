// Loads a saved photo as a `File` so that it can be edited. Needs the bucket's CORS settings
// from cors.json (see README).
export async function fetchImage(image) {
  const url = new URL(image.url);
  // <img> tags leave copies of the photo in the service worker and browser caches that scripts
  // aren't allowed to read, so ask for it under a different URL
  url.searchParams.set("edit", "1");

  const response = await fetch(url, { cache: "no-store" });
  if (!response.ok) throw new Error(`Unable to load image: ${response.status}`);

  const blob = await response.blob();
  return new File([blob], image.name, { type: blob.type });
}
