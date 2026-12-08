/** Chrome names saved PDFs from the print job title. Keep the chart title
 * in place through the save dialog, without changing the normal tab title. */
export function installChartPrintTitle(win: Window, getTitle: () => string | undefined) {
  let previousTitle: string | null = null;
  const prepare = () => {
    const title = getTitle()?.trim();
    if (!title || previousTitle !== null) return;
    previousTitle = win.document.title;
    win.document.title = title;
  };
  const restore = () => {
    if (previousTitle === null) return;
    win.document.title = previousTitle;
    previousTitle = null;
  };
  win.addEventListener("beforeprint", prepare);
  win.addEventListener("afterprint", restore);

  return {
    print() {
      // Charts' File → Print sets the title before the browser captures it.
      prepare();
      try {
        win.print();
      } catch (error) {
        restore();
        throw error;
      }
    },
    dispose() {
      win.removeEventListener("beforeprint", prepare);
      win.removeEventListener("afterprint", restore);
      restore();
    },
  };
}
