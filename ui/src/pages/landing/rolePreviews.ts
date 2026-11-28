export type RoleId = "ORIGINATOR" | "SUPPLIER" | "AUDITOR";

export interface RolePreview {
  label: string;
  title: string;
  amount: string;
  visible: string[];
  hidden: string[];
}

export const ROLE_ORDER: RoleId[] = ["ORIGINATOR", "SUPPLIER", "AUDITOR"];

export const ROLE_PREVIEWS: Record<RoleId, RolePreview> = {
  ORIGINATOR: {
    label: "Originator",
    title: "Whole deal, every leg",
    amount: "15,000.00 QUSDC",
    visible: ["Every leg", "Unit price", "Internal margin", "Delivery port"],
    hidden: [],
  },
  SUPPLIER: {
    label: "Supplier",
    title: "Primary component supply",
    amount: "10,000.00 QUSDC",
    visible: ["Net payout", "Unit price", "Delivery port"],
    hidden: ["Internal margin", "Other legs"],
  },
  AUDITOR: {
    label: "Auditor",
    title: "Ocean freight and customs",
    amount: "5,000.00 QUSDC",
    visible: ["Net payout", "Delivery port"],
    hidden: ["Unit price", "Internal margin", "Stealth envelope"],
  },
};
