import Markdown from "react-markdown";

// Keep pasted notes local. No HTML interpretation, navigation or remote embeds.
export default function NoteMarkdown({ text }: { text: string }) {
  return (
    <div className="journal-typeset">
      <Markdown
        components={{
          a: ({ children }) => <span>{children}</span>,
          img: ({ alt }) => <span>{alt || "〔图片〕"}</span>,
          h1: ({ children }) => <h4>{children}</h4>,
          h2: ({ children }) => <h4>{children}</h4>,
          h3: ({ children }) => <h5>{children}</h5>,
        }}
      >
        {text}
      </Markdown>
    </div>
  );
}
