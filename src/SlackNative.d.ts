import type { ButtonHTMLAttributes, ComponentType, ReactNode, RefObject } from "react";
import type { SlackMessage } from "./Messages";
export type EditorHandle = {
  focus(): void;
  readSelectionRange(): { start: number; end: number };
  requestSelectionRange(value: string, range: { start: number; end: number }): void;
};
export const Action: ComponentType<ButtonHTMLAttributes<HTMLButtonElement> & { label: string }>;
export const Editor: ComponentType<{
  hasFiles: boolean;
  avatars: { start: number; label: string; key: string; render: () => HTMLElement }[];
  editorRef: RefObject<EditorHandle | null>;
  value: string;
  disabled: boolean;
  placeholder: string;
  change: (s: string, caret: number) => void;
  send: () => void;
}>;
export const History: ComponentType<{
  listRef: RefObject<{
    scrollToIndex(options: { index: number; animated: boolean; viewPosition: number }): void;
  } | null>;
  match?: string;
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
export function useNavigation(account: string): {
  selected: string;
  match?: { id: string; ts?: string };
  select: (id: string, ts?: string) => void;
};
export const Picker: ComponentType<{
  label: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}>;
export function activityTime(thread: unknown): string | null;
export const RelativeTimeLabel: ComponentType<{ timestamp: string }>;
export const Snooze: ComponentType<{ schedule: (until: number) => void; dismiss?: () => void }>;

export const ConversationRow: ComponentType<{
  name: string;
  preview: string;
  content?: ReactNode;
  direct: boolean;
  avatar?: ReactNode;
  muted?: boolean;
  replyCount?: number;
  settle?: () => void;
  active?: boolean;
  read?: boolean;
  reopen?: boolean;
  open: () => void;
  disabled?: boolean;
  time?: string;
  status?: string;
  children?: ReactNode;
}>;
export const SlackTimestamp: ComponentType<{ createdAt: string }>;
export const RateNotice: ComponentType<{ label: string }>;
export const ProfileTrigger: ComponentType<{
  open?: () => void;
  name: string;
  label: ReactNode;
  children: ReactNode;
}>;
export function useSlackSettle(enabled: boolean, settle: () => void): void;
export const MessageLinkRouter: ComponentType<{
  linear: boolean;
  resolveFile: typeof import("./inbox").resolveFile;
  classify: (href: string) => "linear" | "github" | undefined;
}>;
export function useSlackFind(show: () => void): void;

export const ThreadFindBar: ComponentType<{
  open: boolean;
  query: string;
  matchCount: number;
  status: "loading" | "error" | null;
  onRetry: () => void;
  activeIndex: number;
  navigationId: number;
  settled: boolean;
  focusRequestId: number;
  onQueryChange: (value: string) => void;
  stepRef: RefObject<((delta: 1 | -1) => void) | null>;
  onStep: (delta: 1 | -1) => void;
  onClose: () => void;
}>;
export function useThreadFindHighlights(input: {
  container: HTMLElement | null;
  query: string;
  activeRowId: string | null;
  activeOccurrence: number;
  navigationId: number;
  onActiveRange: (range: Range | null) => void;
}): void;
export function findThreadSearchOccurrences(text: string, query: string): number[];
export const LinearPreview: ComponentType<{
  url: string;
  children: (issue: { heading: string; status: string; assignee: string } | null) => ReactNode;
}>;
export function overlayOpen(): boolean;
export function onOverlayClose(flush: () => void): () => void;
