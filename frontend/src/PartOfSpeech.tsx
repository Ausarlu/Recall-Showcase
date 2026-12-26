import React from "react";

const positions = [
  "",
  "n.",
  "v.",
  "adj.",
  "adv.",
  "phr. v.",
  "phr.",
  "pron.",
  "prep.",
  "conj.",
  "det.",
  "interj.",
  "其他",
];

export function PartOfSpeech(props: React.ComponentProps<"select">) {
  return (
    <select {...props}>
      {positions.map((position) => (
        <option key={position} value={position}>
          {position || "不填写"}
        </option>
      ))}
    </select>
  );
}
