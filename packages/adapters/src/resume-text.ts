import { extractText } from "unpdf";

const pageLimit = 20;
const textLimit = 32_000;

export async function readResumeText(bytes: Uint8Array) {
  try {
    const { totalPages, text: pages } = await extractText(Uint8Array.from(bytes), {
      pages: Array.from({ length: pageLimit }, (_, index) => index + 1),
    });
    const text = pages.join("\n\n").trim();
    if (!text)
      return {
        error:
          "This PDF has no extractable text. Retrieve a workspace copy of this same id and inspect it visually.",
      };
    return {
      text: text.slice(0, textLimit),
      totalPages,
      truncated: totalPages > pageLimit || text.length > textLimit,
      pagesWithoutText: pages.flatMap((page, index) => (page.trim() ? [] : [index + 1])),
    };
  } catch {
    return {
      error:
        "This PDF could not be read as text. Retrieve a workspace copy of this same id to inspect it, or request an unlocked PDF.",
    };
  }
}
