// Whether this device shows the tabs most tables never open: Lead, Notes and
// Context (build 45). Off until it is switched on under Setup. Client only.

const KEY = "odm:extra-tabs";
const EVENT = "odm-extra-tabs";

export function subscribeExtraTabs(callback: () => void) {
  window.addEventListener(EVENT, callback);
  window.addEventListener("storage", callback);
  return () => {
    window.removeEventListener(EVENT, callback);
    window.removeEventListener("storage", callback);
  };
}

export function extraTabsShown(): boolean {
  try {
    return window.localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

export function showExtraTabs(on: boolean) {
  try {
    window.localStorage.setItem(KEY, on ? "1" : "0");
  } catch {
    // Storage can be denied; the choice is then not kept.
  }
  window.dispatchEvent(new Event(EVENT));
}
