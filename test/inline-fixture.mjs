// Apply the same draft edits on both platforms, restoring the reviewed DOM
// between attempts so every failure isolates one change.
export async function checkInlineEdits(pictures, assertBlocked) {
  const first = pictures.first();
  for (const change of ["remove", "move", "duplicate"]) {
    const restore = await first.evaluateHandle((img, change) => {
      const marker = document.createComment("reviewed position");
      img.before(marker);
      if (change === "duplicate") {
        const copy = img.cloneNode();
        img.after(copy);
        return () => { copy.remove(); marker.remove(); };
      }
      if (change === "remove") img.remove();
      else img.closest("[contenteditable]").prepend(img);
      return () => marker.replaceWith(img);
    }, change);
    await assertBlocked();
    await restore.evaluate(fn => fn());
    await restore.dispose();
  }
  const swap = () => pictures.evaluateAll(([a, b]) => {
    [a.src, b.src] = [b.src, a.src];
    return Promise.all([a.decode(), b.decode()]);
  });
  await swap();
  await assertBlocked();
  await swap();
}

export async function dropImageAtConfirmation(button) {
  await button.evaluate(el => el.addEventListener("click", () => {
    if (document.querySelector("dialog[open]"))
      document.querySelector("[contenteditable] img").remove();
  }, { once: true }));
}
