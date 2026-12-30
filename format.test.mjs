import test from "node:test";
import assert from "node:assert/strict";
import { richText, linkLabel, markdown } from "./src/format.ts";

test("Markdown preserves nested styles, Slack mentions and emoji without parsing code", () => {
  const [block] = richText("**_Hey_** <@U123> :custom: `<@U123>`");
  const [hey, , user, , emoji, , code] = block.elements[0].elements;
  assert.deepEqual(hey.style, { bold: true, italic: true });
  assert.equal(user.user_id, "U123");
  assert.equal(emoji.name, "custom");
  assert.deepEqual(code, { type: "text", text: "<@U123>", style: { code: true } });
  assert.deepEqual(richText(markdown(block)), [block]);
});
test("Slack blocks preserve lists, quotes, code and link labels", () => {
  const [block] = richText(
    "- one\n- two\n\n> quoted\n\n```\nfoo\n```\n\n[link](https://example.org)",
  );
  assert.deepEqual(
    block.elements.map((e) => e.type),
    ["rich_text_list", "rich_text_quote", "rich_text_preformatted", "rich_text_section"],
  );
  assert.equal(block.elements.at(-1).elements[0].url, "https://example.org");
  assert.equal(linkLabel("https://github.com/owner/repo/pull/29"), "owner/repo#29");
  assert.equal(linkLabel("https://linear.app/team/issue/T-1/foo-bar"), "T-1 · foo bar");
});
