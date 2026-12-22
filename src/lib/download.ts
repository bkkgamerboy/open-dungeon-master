// Browser-side file download. One anchor-click helper shared by every
// "save this to disk" control (character sheet PDF, character JSON export)
// so the object URL lifecycle lives in exactly one place.

export function downloadBlob(name: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  // Not at once: the Android app reads the file from this address after the
  // click has returned, and an address already withdrawn failed every export
  // there with "Failed to fetch".
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

// A character name reduced to something every filesystem accepts.
export function filenameSlug(name: string): string {
  return (
    name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "character"
  );
}
