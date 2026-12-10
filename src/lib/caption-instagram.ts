// キャプションのフッター（区切り線の中）にある「インスタ」欄へ、
// お店のInstagramアカウントを入れるための小さな関数
// グルメの型（prompts/genres/gourmet.md）の形：
// ──────────────────
// インスタ　@
// 住所　{住所}
// ──────────────────
// AIが分からないときは「インスタ　@」のまま残るので、
// 人が候補から選んだアカウントで、その行だけを書き換える。

/** 先頭の @ を外して前後の空白を取る（空なら空文字） */
const cleanUsername = (username: string) => (username?? "").trim().replace(/^@+/, "").trim();

// 「インスタ」行の判定：行頭（空白・🆔はあってもよい）が「インスタ」で、
// そのあとに全角スペース・半角スペース・コロン（:／：）のどれかが続く行
// 値が @ でも、すでに入っている @old_id でも対象にする
const INSTAGRAM_LINE = /^\s*(?:🆔\s*)?インスタ(?:\s|　|:|：)/;

// 「住所」行の判定（フッターの中の行を探すときに使う）
const ADDRESS_LINE = /^\s*住所(?:\s|　|:|：)/;

// 区切り線（── が並んだ行）の判定
const SEPARATOR_LINE = /─{5,}/;

/** キャプションに「インスタ」行があるかどうか */
export function hasCaptionInstagramLine(caption: string): boolean {
return (caption?? "").split("\n").some((line) => INSTAGRAM_LINE.test(line));
}

/**
* キャプションの「インスタ」欄に @username を入れる
* - 「インスタ」行があれば、その行全体を「インスタ　@username」に書き換えて返す
* - 「インスタ」行がなくても、区切り線のフッターに「住所」行があれば、
* その直前に「インスタ」行を差し込んで返す
* - どちらの場所も無ければ null を返す（呼び出し側で、従来の
* 「本文の最後にお店情報ブロックを追加する」動きにフォールバックする）
*/
export function setCaptionInstagram(caption: string, username: string): string | null {
const user = cleanUsername(username);
if (!user) return null;
const text = caption?? "";
const lines = text.split("\n");
const instagramLine = `インスタ　@${user}`;

// 1) 既存の「インスタ」行を書き換える
const index = lines.findIndex((line) => INSTAGRAM_LINE.test(line));
if (index >= 0) {
lines[index] = instagramLine;
return lines.join("\n");
}

// 2) 区切り線のフッター（住所行があるもの）の、住所の直前に入れる
const separatorIndex = lines.findIndex((line) => SEPARATOR_LINE.test(line));
if (separatorIndex >= 0) {
for (let i = separatorIndex + 1; i < lines.length; i++) {
if (SEPARATOR_LINE.test(lines[i])) break; // フッターの終わりまで住所が無ければ対象外
if (ADDRESS_LINE.test(lines[i])) {
lines.splice(i, 0, instagramLine);
return lines.join("\n");
}
}
}

// 3) 入れる場所が無い
return null;
}
