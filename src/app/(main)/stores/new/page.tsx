import Link from "next/link";
import { requireOnboardedAccount } from "@/lib/account";
import { StoreRegister } from "@/components/stores/StoreRegister";

// お店の登録画面
export default async function NewStorePage() {
  await requireOnboardedAccount();
  return (
    <div className="space-y-6">
      <div>
        <Link href="/stores" className="text-sm text-stone-500 hover:text-stone-900">← お店の一覧</Link>
        <h1 className="h1 mt-2">お店を登録</h1>
        <p className="mt-1 text-sm text-stone-600">店名と地域名で検索して、お店を選んでください。</p>
      </div>
      <StoreRegister />
    </div>
  );
}
