import type { LucideIcon } from "lucide-react";
import { Bell, ChartLine, Droplets, FileText, LayoutDashboard, Settings } from "lucide-react";
import { useAuthState } from "../lib/auth";

export interface NavItem {
  path: string;
  label: string;
  icon: LucideIcon;
  adminOnly?: boolean;
}

const NAV_ITEMS: readonly NavItem[] = [
  { path: "/", label: "Dashboard", icon: LayoutDashboard },
  { path: "/history", label: "Data History", icon: ChartLine },
  { path: "/pump", label: "Pompa", icon: Droplets, adminOnly: true },
  { path: "/alerts", label: "Alerts", icon: Bell },
  { path: "/reports", label: "Reports", icon: FileText },
  { path: "/settings", label: "Settings", icon: Settings },
];

/** Menu untuk pengguna yang sedang masuk. Menyembunyikan menu bukan pengamanan; backend yang menolak. */
export function useNavItems(): readonly NavItem[] {
  const { session } = useAuthState();
  return NAV_ITEMS.filter((item) => !item.adminOnly || session?.role === "admin");
}

/** Cocokkan URL dengan menu; "/" hanya aktif kalau persis di beranda. */
export function isNavActive(path: string, pathname: string): boolean {
  return path === "/" ? pathname === "/" : pathname.startsWith(path);
}
