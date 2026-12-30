import { useState } from "react";
import { useRouter } from "@tanstack/react-router";
import { LegendList } from "@legendapp/list/react";
import {
  ArrowLeft,
  ArrowUp,
  AtSign,
  Bold,
  CalendarClock,
  Check,
  Code,
  Forward,
  Italic,
  Link,
  MailOpen,
  MessageSquareReply,
  Pencil,
  Plug,
  PlugZap,
  Smile,
  SmilePlus,
  Star,
  Strikethrough,
  X,
  ChevronsDown,
  History as HistoryIcon,
} from "lucide-react";
import { Button } from "./ui/button";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";
import { ComposerPromptEditorTiptap } from "./ComposerPromptEditorTiptap";
import { EMPTY_COMPOSER_CONTEXT_RECORDS } from "./composerContextPresentation";
export { SidebarInset } from "./ui/sidebar";
export { MessageAuthorHeading, TimelineRowTimestamp } from "./chat/TimelineRowParts";

const icons = {
  Back: ArrowLeft,
  "Load older messages": HistoryIcon,
  Send: ArrowUp,
  Mention: AtSign,
  Bold,
  Schedule: CalendarClock,
  Save: Check,
  Code,
  Forward,
  Italic,
  Link,
  "Mark unread": MailOpen,
  "Reply in thread": MessageSquareReply,
  Edit: Pencil,
  Connect: Plug,
  "Disconnect Slack": PlugZap,
  Emoji: Smile,
  React: SmilePlus,
  "Toggle VIP": Star,
  Strike: Strikethrough,
  Cancel: X,
  "Show more Slack conversations": ChevronsDown,
};
export function Action({ label, ...props }) {
  const Icon = icons[label];
  return (
    <SharedTooltipTrigger
      label={label}
      render={
        <Button
          type="button"
          size="icon-sm"
          variant={label === "Send" ? "default" : "ghost"}
          aria-label={label}
          {...props}
        />
      }
    >
      <Icon fill={props["aria-pressed"] ? "currentColor" : "none"} />
    </SharedTooltipTrigger>
  );
}
export function useNavigation() {
  const router = useRouter();
  return router;
}
export function History({ messages, unread, renderRow }) {
  const [index] = useState(() => messages.findIndex((m) => unread(m.ts)));
  return (
    <LegendList
      data={messages}
      keyExtractor={(m) => m.ts}
      renderItem={({ item }) => renderRow(item)}
      extraData={renderRow}
      estimatedItemSize={110}
      initialScrollAtEnd={index < 0}
      {...(index >= 0 ? { initialScrollIndex: { index } } : {})}
      maintainScrollAtEnd
      style={{ flex: 1, minHeight: 0 }}
    />
  );
}
export function Editor({ editorRef, value, disabled, placeholder, change, send }) {
  const [cursor, setCursor] = useState(value.length);
  return (
    <ComposerPromptEditorTiptap
      editorRef={editorRef}
      value={value}
      cursor={Math.min(value.length, cursor)}
      richTextEnabled
      contextRecords={EMPTY_COMPOSER_CONTEXT_RECORDS}
      skills={[]}
      disabled={disabled}
      ariaLabel={placeholder}
      placeholder={placeholder}
      onPaste={() => {}}
      onChange={(text, position) => {
        setCursor(position);
        change(text);
      }}
      onCommandKeyDown={(key, event, list) => {
        if (
          key !== "Enter" ||
          event.shiftKey ||
          event.isComposing ||
          (list && !event.metaKey && !event.ctrlKey)
        )
          return false;
        if (!disabled && value.trim()) send();
        return true;
      }}
    />
  );
}
