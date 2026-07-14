import type { ReactElement, SVGProps } from "react";
import {
  Activity,
  Archive,
  ArrowUpDown,
  Braces,
  Brain,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock3,
  CircleCheck,
  CircleDot,
  CircleX,
  ClipboardList,
  Columns3,
  Copy,
  Cpu,
  Crosshair,
  Download,
  Expand,
  Eye,
  EyeOff,
  File,
  FileBarChart,
  FileSpreadsheet,
  FileText,
  Folder,
  FolderKanban,
  FolderMinus,
  FolderOpen,
  FolderPlus,
  FolderRoot,
  FolderUp,
  Funnel,
  FunnelX,
  Gauge,
  GitBranch,
  Hand,
  Hash,
  History,
  Home,
  Image,
  ImageIcon,
  Layers,
  ListOrdered,
  LoaderCircle,
  LocateFixed,
  Maximize,
  MessageSquarePlus,
  MoreHorizontal,
  MousePointer,
  PanelLeft,
  Pencil,
  Printer,
  RotateCw,
  Rows3,
  Ruler,
  Save,
  ScanLine,
  ScanSearch,
  Search,
  SearchCheck,
  Share2,
  Shapes,
  Sheet,
  StickyNote,
  Table,
  Target,
  Trash2,
  TriangleAlert,
  Wifi,
  WifiOff,
  X,
  XCircle,
  ZoomIn,
  ZoomOut
} from "lucide-react";

export type IconProps = SVGProps<SVGSVGElement> & {
  size?: number | string;
};

export type IconComponent = (props: IconProps) => ReactElement;

function normalizeIconProps({ size = 24, className, ...props }: IconProps) {
  return {
    width: size,
    height: size,
    className: ["app-icon", className].filter(Boolean).join(" "),
    "aria-hidden": props["aria-hidden"] ?? true,
    focusable: props.focusable ?? false,
    ...props
  } as IconProps;
}

function makeCustomIcon(children: ReactElement | ReactElement[]): IconComponent {
  return function CustomIcon(props: IconProps) {
    return (
      <svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg" {...normalizeIconProps(props)}>
        {children}
      </svg>
    );
  };
}

export const ExtractIqIcons = {
  Valve: makeCustomIcon([
    <path key="1" d="M3 12H8" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />,
    <path key="2" d="M16 12H21" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />,
    <path key="3" d="M8 8L12 12L8 16" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />,
    <path key="4" d="M16 8L12 12L16 16" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
  ]),
  Pipeline: makeCustomIcon([
    <path key="1" d="M3 12H8" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />,
    <circle key="2" cx="12" cy="12" r="2" stroke="currentColor" strokeWidth="2" />,
    <path key="3" d="M16 12H21" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />,
    <path key="4" d="M12 4V8" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />,
    <path key="5" d="M12 16V20" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
  ]),
  InstrumentTag: makeCustomIcon([
    <circle key="1" cx="12" cy="10" r="5" stroke="currentColor" strokeWidth="2" />,
    <path key="2" d="M12 15V20" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />,
    <path key="3" d="M9 20H15" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />,
    <path key="4" d="M10 10H14" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
  ]),
  MethaneSource: makeCustomIcon([
    <path key="1" d="M7 16C5.3 16 4 14.7 4 13C4 11.4 5.2 10.1 6.8 10C7.3 7.7 9.4 6 12 6C14.2 6 16.1 7.3 16.9 9.2C18.7 9.5 20 11 20 12.8C20 14.6 18.6 16 16.8 16H7Z" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />,
    <path key="2" d="M9 19C9.8 20 11.1 20 12 19" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />,
    <path key="3" d="M14 19C14.8 20 16.1 20 17 19" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
  ]),
  AiBoundingBox: makeCustomIcon([
    <path key="1" d="M8 4H5V7" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />,
    <path key="2" d="M16 4H19V7" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />,
    <path key="3" d="M19 17V20H16" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />,
    <path key="4" d="M8 20H5V17" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />,
    <circle key="5" cx="12" cy="12" r="2.5" stroke="currentColor" strokeWidth="2" />
  ]),
  ReviewRequired: makeCustomIcon([
    <path key="1" d="M12 3L19 6V11C19 16 15.8 20.2 12 21C8.2 20.2 5 16 5 11V6L12 3Z" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />,
    <path key="2" d="M12 8V13" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />,
    <path key="3" d="M12 16H12.01" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
  ]),
  HumanVerified: makeCustomIcon([
    <path key="1" d="M12 3L19 6V11C19 16 15.8 20.2 12 21C8.2 20.2 5 16 5 11V6L12 3Z" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />,
    <path key="2" d="M9 12L11 14L15 10" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
  ]),
  ExtractionComplete: makeCustomIcon([
    <rect key="1" x="3" y="4" width="7" height="9" rx="1.5" stroke="currentColor" strokeWidth="2" />,
    <path key="2" d="M13 8H17" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />,
    <path key="3" d="M16 6L18 8L16 10" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />,
    <path key="4" d="M14 14H21" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />,
    <path key="5" d="M14 18H21" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />,
    <path key="6" d="M14 22H21" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
  ]),
  EvidenceLink: makeCustomIcon([
    <path key="1" d="M7 5H4V8" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />,
    <path key="2" d="M12 5H15V8" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />,
    <path key="3" d="M15 11V14H12" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />,
    <path key="4" d="M7 14H4V11" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />,
    <path key="5" d="M15 10H18" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />,
    <path key="6" d="M19 7H21" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />,
    <path key="7" d="M19 12H21" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />,
    <path key="8" d="M19 17H21" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
  ]),
  ExtractiqAppIcon: makeCustomIcon([
    <path key="1" d="M6 3H14L18 7V21H6V3Z" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />,
    <path key="2" d="M14 3V7H18" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />,
    <path key="3" d="M9 11H12" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />,
    <path key="4" d="M9 15H15" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />,
    <path key="5" d="M9 19H13" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />,
    <path key="6" d="M15.5 10.5H19V14" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
  ])
} as const;

export const UtilityIcons = {
  Activity,
  Archive,
  ArrowUpDown,
  Braces,
  Brain,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock3,
  CircleCheck,
  CircleDot,
  CircleX,
  ClipboardList,
  Columns3,
  Copy,
  Cpu,
  Crosshair,
  Download,
  Expand,
  Eye,
  EyeOff,
  File,
  FileBarChart,
  FileSpreadsheet,
  FileText,
  Folder,
  FolderKanban,
  FolderMinus,
  FolderOpen,
  FolderPlus,
  FolderRoot,
  FolderUp,
  Funnel,
  FunnelX,
  Gauge,
  GitBranch,
  Hand,
  Hash,
  History,
  Home,
  Image,
  ImageIcon,
  Layers,
  ListOrdered,
  LoaderCircle,
  LocateFixed,
  Maximize,
  MessageSquarePlus,
  MoreHorizontal,
  MousePointer,
  PanelLeft,
  Pencil,
  Printer,
  RotateCw,
  Rows3,
  Ruler,
  Save,
  ScanLine,
  ScanSearch,
  Search,
  SearchCheck,
  Share2,
  Shapes,
  Sheet,
  StickyNote,
  Table,
  Target,
  Trash2,
  TriangleAlert,
  Wifi,
  WifiOff,
  X,
  XCircle,
  ZoomIn,
  ZoomOut
} as const;

export const Icons = {
  ...UtilityIcons,
  ...ExtractIqIcons
} as const;
