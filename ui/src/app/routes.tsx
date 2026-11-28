import type { RouteObject } from "react-router-dom";
import { ConnectPage } from "./pages/ConnectPage";
import { DealPage } from "./pages/DealPage";
import { LegPage } from "./pages/LegPage";
import { NewDealPage } from "./pages/NewDealPage";
import { OpenDealPage } from "./pages/OpenDealPage";

export const appChildren: RouteObject[] = [
  { index: true, element: <OpenDealPage /> },
  { path: "connect", element: <ConnectPage /> },
  { path: "deals/new", element: <NewDealPage /> },
  { path: "deals/:id", element: <DealPage /> },
  { path: "deals/:id/legs/:n", element: <LegPage /> },
];
