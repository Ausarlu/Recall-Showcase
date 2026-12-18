import React, { createContext, useContext } from "react";

export const PersonalIpaContext = createContext<Record<string, string | null>>(
  {},
);

/** Resolve the same personal override for both display and optional controls. */
export function useWordIpa(ipa?: string | null, wordId?: string) {
  const personal = useContext(PersonalIpaContext);
  const value = (wordId && personal[wordId]) || ipa;
  return typeof value === "string" ? value.trim() : "";
}

/** Display supplied US IPA without inventing or converting pronunciations. */
export function WordDisplay({
  word,
  ipa,
  wordId,
  showIpa = true,
}: {
  word: string;
  wordId?: string;
  ipa?: string | null;
  showIpa?: boolean;
}) {
  const pronunciation = useWordIpa(ipa, wordId);
  return (
    <span className="word-display">
      <span className="word-spelling" lang="en">
        {word}
      </span>
      {showIpa && pronunciation && (
        <span
          className="word-ipa"
          lang="en-US"
          aria-label={`美式音标 ${pronunciation}`}
        >
          {pronunciation}
        </span>
      )}
    </span>
  );
}
