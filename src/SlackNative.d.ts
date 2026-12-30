import type { ButtonHTMLAttributes, ComponentType, ReactNode, RefObject } from "react";
import type { SlackMessage } from "./Messages";
export type EditorHandle = {
  focus(): void;
  readSelectionRange(): { start: number; end: number };
  requestSelectionRange(value: string, range: { start: number; end: number }): void;
};
export const Action: ComponentType<ButtonHTMLAttributes<HTMLButtonElement> & { label: string }>;
export const Editor: ComponentType<{
  editorRef: RefObject<EditorHandle | null>;
  value: string;
  disabled: boolean;
  placeholder: string;
  change: (s: string) => void;
  send: () => void;
}>;
export const History: ComponentType<{
  messages: SlackMessage[];
  unread: (ts: string) => boolean;
  renderRow: (m: SlackMessage) => ReactNode;
}>;
export const SidebarInset: ComponentType<{ children: ReactNode }>;
export const MessageAuthorHeading: ComponentType<{ children: string }>;
export const TimelineRowTimestamp: ComponentType<{
  createdAt: string;
  timestampFormat: string;
  alwaysVisible: boolean;
}>;
export function useNavigation(): {
  subscribe: (type: "onBeforeNavigate", fn: () => void) => () => void;
};
