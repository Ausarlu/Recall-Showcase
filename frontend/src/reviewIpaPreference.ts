export const REVIEW_IPA_KEY = "v1.review.ipa.visibility.v1";

export function readReviewIpa(storage: Pick<Storage, "getItem"> | null) {
  try {
    // Missing/unknown preferences preserve V1's existing visible default.
    return storage?.getItem(REVIEW_IPA_KEY) !== "hidden";
  } catch {
    return true;
  }
}

export function saveReviewIpa(
  storage: Pick<Storage, "setItem"> | null,
  visible: boolean,
) {
  try {
    if (!storage) return false;
    storage.setItem(REVIEW_IPA_KEY, visible ? "visible" : "hidden");
    return true;
  } catch {
    return false;
  }
}
