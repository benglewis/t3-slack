import test from "node:test";
import assert from "node:assert/strict";
import {
  forwardMessage,
  quoteMessage,
  messageButtons,
  agentTasks,
  composerShortcodes,
  messageLines,
  richText,
  linkLabel,
  ticketPreview,
  markdown,
} from "./src/format.ts";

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

import {
  pastedMentions,
  previewText,
  displayNames,
  editMentions,
  encodeMentions,
} from "./src/mentions.ts";
import { slackTarget } from "./src/format.ts";
test("display names preserve distinct Slack identities across insertions and edits", () => {
  const bindings = [];
  const text = displayNames("<@U1> and <@U2|alex>", { U1: "Alex Kim", U2: "Alex Kim" }, bindings);
  assert.equal(text, "@Alex Kim and @Alex Kim");
  const next = "Hi " + text;
  const moved = editMentions(text, next, bindings, 3);
  assert.equal(encodeMentions(next, moved), "Hi <@U1> and <@U2>");
  const edited = next.replace("Alex", "Sam");
  assert.equal(
    encodeMentions(edited, editMentions(next, edited, moved, 7)),
    "Hi @Sam Kim and <@U2>",
  );
  assert.equal(encodeMentions("@Alex Kim", []), "@Alex Kim");
});
test("Slack forward links resolve the linked reply rather than its parent", () => {
  assert.deepEqual(
    slackTarget(
      "https://team.slack.com/archives/C123/p1700000000123456?thread_ts=1699999999.000001",
    ),
    { channel: "C123", ts: "1700000000.123456", root: "1699999999.000001" },
  );
  assert.equal(
    slackTarget("https://team.slack.com.example.com/archives/C123/p1700000000123456"),
    null,
  );
});

test("Slack links distinguish standalone messages from replies and ignore invalid roots", () => {
  const url = "https://team.slack.com/archives/D234/p1700000000123456";
  const target = { channel: "D234", ts: "1700000000.123456" };
  assert.deepEqual(slackTarget(url), target);
  assert.deepEqual(slackTarget(url + "?thread_ts=bad"), target);
  assert.deepEqual(slackTarget(url + "?cid=D234&amp;thread_ts=1699999999.000001"), {
    ...target,
    root: "1699999999.000001",
  });
});

import { formatParagraphs } from "./src/format.ts";
test("paragraph actions preserve mention offsets and exclude the next unselected line", () => {
  const input = "@Alex\n@Pat\nNext";
  const quote = formatParagraphs(input, { start: 0, end: 11 }, "quote");
  assert.equal(quote.text, "> @Alex\n> @Pat\nNext");
  assert.equal(quote.offset(6), 10);
  assert.equal(formatParagraphs(quote.text, quote.range, "quote").text, input);
  assert.equal(
    formatParagraphs(input, { start: 0, end: 11 }, "ordered").text,
    "1. @Alex\n2. @Pat\nNext",
  );
  assert.equal(formatParagraphs("## Title", { start: 4, end: 4 }, "plain").text, "Title");
  assert.equal(formatParagraphs("", { start: 0, end: 0 }, "quote").range.start, 2);
  const heading = formatParagraphs("Title", { start: 0, end: 0 }, "h2");
  assert.equal(richText(heading.text)[0].elements[0].elements[0].style.bold, true);
});

test("mixed paragraphs preserve blank lines, inline styles and mentions", () => {
  const mention = { type: "user", user_id: "U1" };
  const text = { type: "text", text: "שלום hello!\n\nEnglish עברית", style: { bold: true } };
  assert.deepEqual(messageLines([mention, text]), [
    [mention, { ...text, text: "שלום hello!" }],
    [],
    [{ ...text, text: "English עברית" }],
  ]);
});

test("Slack buttons only navigate directly for web links without confirmations", () => {
  const button = {
    type: "button",
    text: { text: "Open finding" },
    url: "https://example.org/item",
  };
  const items = messageButtons({
    blocks: [
      { type: "actions", elements: [button, { ...button, url: "javascript:bad" }] },
      { type: "section", accessory: { ...button, confirm: {} } },
    ],
    actions: [{ type: "button", text: "Approve" }],
  });
  assert.deepEqual(
    items.map((x) => x.url),
    [undefined, button.url, undefined, undefined],
  );
  assert.equal(items[1].label, "Open finding");
});

test("forward requests a Slack preview for the original reply with or without a note", () => {
  const url =
    "https://example.slack.com/archives/C1/p1700000001000002?thread_ts=1700000000.000001&cid=C1";
  for (const note of ["", "  ", "For review"])
    assert.deepEqual(forwardMessage("D2", note, url), {
      channel: "D2",
      text: note.trim() ? note + "\n" + url : url,
      ...(note.trim()
        ? {
            blocks: [
              {
                type: "rich_text",
                elements: [
                  ...richText(note)[0].elements,
                  { type: "rich_text_section", elements: [{ type: "link", url }] },
                ],
              },
            ],
          }
        : {}),
      unfurl_links: true,
      unfurl_media: true,
    });
  assert.throws(() => forwardMessage("D2", "note"), /Missing Slack permalink/);
});

test("sidebar previews decode Slack escapes once after resolving mentions", () => {
  assert.equal(
    previewText("&gt; For the memory leak, <@U1> &amp; &lt;@U1&gt; &amp;gt;", { U1: "Pat" }),
    "> For the memory leak, @Pat & <@U1> &gt;",
  );
});

test("T3 quotes keep raw Markdown and mention syntax literal, with rich notes", () => {
  const text = " **literal**\n<@U1> & <tag>\n";
  const result = quoteMessage("C2", "**Review** <@U2>", text);
  const [note, quote] = result.blocks[0].elements;
  assert.equal(note.elements[0].style.bold, true);
  assert.equal(note.elements.at(-1).user_id, "U2");
  assert.deepEqual(quote, { type: "rich_text_quote", elements: [{ type: "text", text }] });
  assert.deepEqual(quoteMessage("C2", "", text).blocks[0].elements, [quote]);
  assert.throws(() => quoteMessage("C2", "", "a".repeat(40001)), /too long/);
});

import { sessionPrompt, appendSlackPrompt } from "./src/format.ts";
test("Slack session drafts contain only the selection and exact permalink, preserving existing text", () => {
  const url =
    "https://team.slack.com/archives/D1/p1798702080125089?thread_ts=1798702000.000001&cid=D1";
  assert.equal(sessionPrompt("", url), url);
  assert.equal(sessionPrompt("  ", url), url);
  const text = "first line\n  second line";
  assert.equal(
    appendSlackPrompt("draft\n", sessionPrompt(text, url)),
    "draft\n\n" + text + "\n\n" + url,
  );
  assert.equal(appendSlackPrompt("", url), url);
  assert.throws(() => sessionPrompt(text, undefined), /Missing/);
});

import { conversationHits } from "./src/mentions.ts";
test("conversation find keeps every matching post and nested reply within the selected room", () => {
  const room = {
    id: "D1",
    messages: [
      { ts: "1", text: "Project Alpha" },
      { ts: "2", text: "other" },
      { ts: "3", thread_ts: "1", text: "ALPHA &amp; <@U2>" },
      { ts: "4", thread_ts: "2", files: [{ name: "alpha.png" }] },
    ],
  };
  const people = { U2: "Pat" };
  const remote = [
    { channel: "D2", root: "5", ts: "5", text: "Alpha elsewhere" },
    { channel: "D1", root: "1", ts: "3", text: "duplicate" },
    { channel: "D1", root: "0", ts: "0.1", text: "older alpha" },
  ];
  const results = conversationHits(room, people, " ALPHA ", remote);
  assert.deepEqual(
    results.map((hit) => [hit.root, hit.ts]),
    [
      ["2", "4"],
      ["1", "3"],
      ["1", "1"],
      ["0", "0.1"],
    ],
  );
  assert.equal(results[1].text, "ALPHA & @Pat");
  assert.equal(conversationHits(room, people, "@pat", [])[0].ts, "3");
  assert.deepEqual(conversationHits(room, people, " ", remote), []);
});

test("paste links unique handles and display names without guessing ambiguous users", () => {
  const users = { U1: "Alex Kim", U2: "Zoë", U3: "Sam", U4: "Sam" };
  const pasted = pastedMentions(
    "Hi @ABC, @Alex Kim and @Zoë! <@U1> @Sam me@abc @abc.more `@abc` https://example.org/@abc",
    users,
    { U1: { handle: "abc" } },
  );
  assert.equal(
    encodeMentions(pasted.text, pasted.bindings),
    "Hi <@U1>, <@U1> and <@U2>! <@U1> @Sam me@abc @abc.more `@abc` https://example.org/@abc",
  );
});

test("ticket previews preserve Slack attachment fields and Block Kit metadata", () => {
  const url = "https://linear.app/team/issue/ABC-12/ship-it";
  const card = ticketPreview({
    blocks: [
      {
        type: "section",
        text: { text: "*<" + url + "|ABC-12 Ship it>*" },
        fields: [
          { text: "*Status*\nIn Progress" },
          { text: "*Assignee:* <@U1>" },
          { text: "*Project*\nRelease" },
        ],
      },
    ],
  });
  assert.equal(card.heading, "ABC-12 Ship it");
  assert.deepEqual(card.fields, [
    ["Status", "In Progress"],
    ["Assignee", "<@U1>"],
    ["Project", "Release"],
  ]);
  const pr = ticketPreview({
    title_link: "https://github.com/org/repo/pull/12",
    title: "Fix sync",
    fields: [{ title: "State", value: "Merged" }],
  });
  assert.equal(pr.heading, "org/repo#12 · Fix sync");
  assert.deepEqual(pr.fields, [["State", "Merged"]]);
  assert.equal(ticketPreview({ title_link: "https://example.org/issues/12" }), undefined);
});

test("Slack agent task and plan status updates", () => {
  assert.deepEqual(
    agentTasks([
      { type: "task_card", title: "Checking", status: "in_progress" },
      { type: "plan", tasks: [{ title: "Reading", status: "complete", details: "Done" }] },
    ]),
    [
      { title: "Checking", status: "in progress", details: "" },
      { title: "Reading", status: "complete", details: "Done" },
    ],
  );
});

test("composer emoji ranges keep adjacent aliases and skin tones outside code and URLs", () => {
  const text =
    "שלום :wave::skin-tone-3::custom-name: `:abc:` https://example.com/:wave: :unfinished";
  const found = composerShortcodes(text);
  assert.deepEqual(
    found.map((m) => m.name),
    ["wave::skin-tone-3", "custom-name"],
  );
  for (const m of found) assert.equal(text.slice(m.start, m.start + m.label.length), m.label);
});

import { compactLinks } from "./src/format.ts";
import { emojiAt, matchingEmoji } from "./src/mentions.ts";
test("emoji completion matches aliases, custom names and excludes URLs, code and time", () => {
  assert.deepEqual(emojiAt("Hi :ab", 6), { start: 3, end: 6, term: "ab" });
  for (const text of ["12:30", "https://site/:ab", "hi :abc:", "`:abc"])
    assert.equal(emojiAt(text, text.length), null);
  assert.deepEqual(matchingEmoji(["abc", "custom_abc", "ab", "apple"], "ab"), [
    "ab",
    "abc",
    "custom_abc",
  ]);
  assert.equal(matchingEmoji(["linked_paperclips", "+1"], "like")[0], "+1");
});
test("sidebar links retain labels and compact PR references beside emoji", () => {
  assert.equal(
    compactLinks("review :pray: <https://github.com/o/r/pull/42> <https://example.org|here>"),
    "review :pray: o/r#42 here",
  );
});
