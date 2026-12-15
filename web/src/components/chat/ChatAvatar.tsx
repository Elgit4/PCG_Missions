import type { CSSProperties } from "react";
import { Users } from "lucide-react";
import { clothFor } from "./chat-format";

export function initials(value: string): string {
  return value.trim().split(/\s+/).slice(0, 2).map((part) => part[0] || "").join("").toUpperCase() || "PC";
}

export function ChatAvatar({ name, seed, group = false, size = "md" }: { name: string; seed: string; group?: boolean; size?: "sm" | "md" | "lg" }) {
  const cloth = clothFor(seed);
  return (
    <span className={`cmi-chat-avatar is-${size} weave-${cloth.weave}` + (group ? " is-group" : "")}
      style={{ "--cloth-ground": cloth.ground, "--cloth-thread": cloth.thread } as CSSProperties} aria-hidden="true">
      <span>{group ? <Users size={size === "sm" ? 12 : 16} /> : initials(name)}</span>
    </span>
  );
}
