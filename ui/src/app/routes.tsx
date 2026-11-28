import type { RouteObject } from "react-router-dom";
import { SettingsPage } from "./pages/SettingsPage";
import { DealPage } from "./pages/DealPage";
import { LegPage } from "./pages/LegPage";
import { NewDealPage } from "./pages/NewDealPage";
import { TransfersPage } from "./pages/TransfersPage";
import { OpenDealPage } from "./pages/OpenDealPage";

export const appChildren: RouteObject[] = [
  { index: true, element: <OpenDealPage /> },
  { path: "settings", element: <SettingsPage /> },
  { path: "transfers", element: <TransfersPage /> },
  { path: "deals/new", element: <NewDealPage /> },
  { path: "deals/:id", element: <DealPage /> },
  { path: "deals/:id/legs/:n", element: <LegPage /> },
];
