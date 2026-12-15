import { Fragment } from "react";
import { tokenizeChatText } from "./chat-format";

export function ChatText({ body }: { body: string }) {
  return <>{tokenizeChatText(body).map((token, index) => {
    if (token.kind === "link") {
      return <a key={index} href={token.value} target="_blank" rel="noopener noreferrer nofollow">{token.value}</a>;
    }
    if (token.kind === "bold") return <strong key={index}>{token.value}</strong>;
    if (token.kind === "italic") return <em key={index}>{token.value}</em>;
    return <Fragment key={index}>{token.value}</Fragment>;
  })}</>;
}
