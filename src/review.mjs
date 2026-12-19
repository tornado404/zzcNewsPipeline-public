import { diffArrays } from "diff";
import { renderMarkdown } from "./markdown.mjs";

export function compareVersions(base, target) {
  let before = 0, after = 0;
  const changes = [];
  for (const part of diffArrays(base.paragraphs, target.paragraphs)) {
    const count = part.value.length;
    if (part.added || part.removed) {
      const start = (part.added ? after : before) + 1;
      changes.push({
        kind: part.added ? "added" : "removed",
        start,
        count,
        html: renderMarkdown(part.value),
      });
    }
    if (!part.added) before += count;
    if (!part.removed) after += count;
  }
  return { titleChanged: base.title !== target.title, changes };
}
