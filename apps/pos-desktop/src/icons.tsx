import {
  ArrowLeft,
  Banknote,
  ChartColumn,
  Check,
  CircleCheck,
  Cloud,
  CreditCard,
  Delete,
  Ellipsis,
  Keyboard,
  Layers,
  LogOut,
  Menu,
  Monitor,
  Moon,
  Package,
  Palette,
  Pause,
  Percent,
  Printer,
  Receipt,
  Search,
  Settings,
  ShieldCheck,
  ShoppingCart,
  Smartphone,
  Star,
  Sun,
  Tablet,
  Trash2,
  TriangleAlert,
  User,
  Wallet,
  Wifi,
  X,
  type LucideIcon
} from "lucide-react";

/**
 * Un seul jeu d'icônes au trait (Lucide, licence ISC), embarqué dans l'application : aucune ressource distante,
 * aucun emoji. Les écrans utilisent des noms stables ; changer d'icône se fait ici.
 */
const icons = {
  cart: ShoppingCart,
  cash: Wallet,
  receipt: Receipt,
  chart: ChartColumn,
  box: Package,
  layers: Layers,
  settings: Settings,
  logout: LogOut,
  sun: Sun,
  moon: Moon,
  check: Check,
  done: CircleCheck,
  alert: TriangleAlert,
  palette: Palette,
  printer: Printer,
  user: User,
  wifi: Wifi,
  monitor: Monitor,
  tablet: Tablet,
  phone: Smartphone,
  menu: Menu,
  back: ArrowLeft,
  cloud: Cloud,
  shield: ShieldCheck,
  search: Search,
  keyboard: Keyboard,
  backspace: Delete,
  close: X,
  pause: Pause,
  star: Star,
  trash: Trash2,
  percent: Percent,
  more: Ellipsis,
  banknote: Banknote,
  card: CreditCard
} satisfies Record<string, LucideIcon>;

export type IconName = keyof typeof icons;

export function Icon({ name, size = 18, title, strokeWidth = 1.75 }: { name: IconName; size?: number; title?: string; strokeWidth?: number }) {
  const Glyph = icons[name];
  return <Glyph size={size} strokeWidth={strokeWidth} aria-hidden={title ? undefined : true} role={title ? "img" : undefined} aria-label={title} focusable={false} />;
}
