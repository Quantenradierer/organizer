import { BrowserRouter, Route, Routes } from "react-router";
import { Layout } from "@/components/layout";
import { GroupPage } from "@/modules/groups/GroupPage";
import { JoinPage } from "@/modules/groups/JoinPage";
import { ReceiptsPage } from "@/modules/receipts/ReceiptsPage";
import { SettingsPage } from "@/modules/settings/SettingsPage";
import { ShoppingPage } from "@/modules/shopping/ShoppingPage";

export function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route element={<Layout />}>
          <Route index element={<ShoppingPage />} />
          <Route path="receipts" element={<ReceiptsPage />} />
          <Route path="group" element={<GroupPage />} />
          <Route path="settings" element={<SettingsPage />} />
          <Route path="join/:code" element={<JoinPage />} />
          <Route path="*" element={<ShoppingPage />} />
        </Route>
      </Routes>
    </BrowserRouter>
  );
}
