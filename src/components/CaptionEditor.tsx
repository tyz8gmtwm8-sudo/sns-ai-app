// キャプションの入力欄
// （お店の情報は、キャプションタブの「🏪 お店の情報をキャプションに入れる」で、登録済みのお店から入れる）
export function CaptionEditor({ name, defaultValue }: { name: string; defaultValue: string }) {
  return <textarea name={name} rows={22} className="input" defaultValue={defaultValue} />;
}
