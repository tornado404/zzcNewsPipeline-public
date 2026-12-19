// Use same-origin editor tools with an input schema we can actually populate.
// Submission always uses the reviewed editor's visible publish control.
export async function fillWithWebMcp(page, title, paragraphs) {
  return page
    .evaluate(
      async ({ title, paragraphs }) => {
        const mc = document.modelContext || navigator.modelContext;
        if (typeof mc?.getTools !== "function") return false;
        for (const tool of await mc.getTools()) {
          if (
            !/fill|edit.*draft|填写|填充/.test(tool.name) ||
            /submit|publish|delete|send|发布|提交/i.test(tool.name) ||
            tool.annotations?.consequentialHint
          )
            continue;
          const props = tool.inputSchema?.properties || {};
          const fields = {
            title,
            content: paragraphs.join("\n\n"),
            body: paragraphs.join("\n\n"),
            paragraphs,
          };
          const input = Object.fromEntries(
            Object.keys(props)
              .filter((k) => Object.hasOwn(fields, k))
              .map((k) => [k, fields[k]]),
          );
          if (
            !Object.keys(input).length ||
            (tool.inputSchema?.required || []).some(
              (k) => !Object.hasOwn(input, k),
            )
          )
            continue;
          if (typeof mc.executeTool === "function")
            await mc.executeTool(tool, input);
          else if (typeof tool.execute === "function")
            await tool.execute(input);
          else continue;
          return true;
        }
        return false;
      },
      { title, paragraphs },
    )
    .catch(() => false);
}
