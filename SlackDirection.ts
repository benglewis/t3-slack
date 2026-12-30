import { Extension } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";
import { Plugin, type EditorState } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { textDirection } from "~/textDirection";

function directions(doc: Node) {
  const decorations: Decoration[] = [];
  const lines = new Map<Node, string>();
  let previous = "ltr";
  doc.descendants((block, pos) => {
    if (!block.isTextblock) {
      if (block.isBlock)
        decorations.push(Decoration.node(pos, pos + block.nodeSize, { dir: "auto" }));
      return;
    }
    let dir = block.type.spec.code ? "ltr" : undefined;
    block.forEach((node) => {
      if (dir || !node.isText || node.marks.some((m) => m.type.spec.code || m.type.name === "link"))
        return;
      const letter = node.text?.match(/\p{L}/u)?.[0];
      if (letter) dir = textDirection(letter);
    });
    dir ??= previous;
    if (!block.type.spec.code) previous = dir;
    lines.set(block, dir);
    decorations.push(Decoration.node(pos, pos + block.nodeSize, { dir }));
    return false;
  });
  return { lines, decorations: DecorationSet.create(doc, decorations) };
}

const cache = new WeakMap<Node, ReturnType<typeof directions>>();
function layout(state: EditorState) {
  let value = cache.get(state.doc);
  if (!value) {
    value = directions(state.doc);
    cache.set(state.doc, value);
  }
  return value;
}

export function slackCaret(state: EditorState) {
  return layout(state).lines.get(state.selection.$head.parent) ?? "ltr";
}

export const SlackDirection = Extension.create({
  name: "slackDirection",
  addProseMirrorPlugins() {
    return [
      new Plugin({
        props: {
          decorations: (state) => layout(state).decorations,
          attributes: (state) => ({ dir: slackCaret(state) }),
        },
      }),
    ];
  },
});
