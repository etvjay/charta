import { Navigate, type RouteObject } from "react-router-dom";
import { SettingsPage } from "./pages/SettingsPage";
import { DealPage } from "./pages/DealPage";
import { LegPage } from "./pages/LegPage";
import { NewDealPage } from "./pages/NewDealPage";
import { TransfersPage } from "./pages/TransfersPage";
import { OpenDealPage } from "./pages/OpenDealPage";
import { GuidePage } from "./pages/GuidePage";
import { BusinessPage } from "./pages/BusinessPage";

export const appChildren: RouteObject[] = [
  { index: true, element: <OpenDealPage /> },
  { path: "settings", element: <SettingsPage /> },
  { path: "transfers", element: <Navigate to="/app/transfers/key" replace /> },
  { path: "transfers/:tab", element: <TransfersPage /> },
  { path: "business", element: <BusinessPage /> },
  { path: "guide", element: <GuidePage /> },
  { path: "deals/new", element: <Navigate to="/app/deals/new/deal" replace /> },
  { path: "deals/new/:step", element: <NewDealPage /> },
  { path: "deals/:id", element: <DealPage /> },
  { path: "deals/:id/legs/:n", element: <LegPage /> },
];
