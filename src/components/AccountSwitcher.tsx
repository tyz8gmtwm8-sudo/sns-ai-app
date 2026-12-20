// アカウント切り替えメニュー（ヘッダーに表示）
// 表示名はサーバー側で用意して、開閉や「切り替え中…」の表示はAccountMenu（ブラウザ側）に任せる
import { AccountMenu, type AccountMenuItem } from "@/components/AccountMenu";
import { accountLabel } from "@/lib/account";
import type { Account } from "@/lib/types";

export function AccountSwitcher({ current, accounts }: { current: Account; accounts: Account[] }) {
  // 2つ以上のチームのアカウントが並ぶときだけ、どのチームのものかを名前に添える
  const multiTeam = new Set(accounts.map((a) => a.team_id)).size > 1;
  const toItem = (a: Account): AccountMenuItem => ({
    id: a.id,
    label: multiTeam && a.teams?.name ? `${accountLabel(a)}（${a.teams.name}）` : accountLabel(a),
    onboarded: a.onboarded,
  });
  return <AccountMenu current={toItem(current)} items={accounts.map(toItem)} />;
}
