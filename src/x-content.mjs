import { franc } from "franc-min";

export const xCoverLayout =
  "Panoramic X Articles cover with a 5:2 aspect ratio (width to height), with the subject and key details centered.";

export function checkEnglish(text, field) {
  // Short titles, names and labels are too short for statistical detection.
  const prose =
    typeof text === "string" ? text.replace(/https?:\/\/\S+/gi, "") : "";
  if (
    !/[a-z]/i.test(prose) ||
    /(?=\p{Letter})\P{Script=Latin}|\p{Cf}/u.test(text) ||
    (prose.length >= 180 && franc(prose) !== "eng")
  ) {
    throw Error("X " + field + "须为英文，请重新生成");
  }
}

export function checkXWriting({ title, paragraphs }) {
  checkEnglish(title, "标题");
  if (title.length > 100 || /[\r\n]/.test(title))
    throw Error("X 标题须为单行，最多 100 个字符");
  checkEnglish(paragraphs.join("\n"), "正文");
  for (const paragraph of paragraphs) {
    if (paragraph.length >= 250) checkEnglish(paragraph, "段落");
  }
}

export function checkXContent({ title, paragraphs, imageText }) {
  checkXWriting({ title, paragraphs });
  if (typeof imageText !== "string")
    throw Error("缺少 X 封面的图中文字核对结果");
  if (imageText) checkEnglish(imageText, "配图文字");
}
