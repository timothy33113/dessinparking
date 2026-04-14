"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  MapContainer,
  TileLayer,
  useMapEvents,
  useMap,
  Polyline,
  Polygon,
  Marker,
} from "react-leaflet";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { toPng } from "html-to-image";

// --- Types ---

interface ParkingSpot {
  id: string;
  center: [number, number];
  rotation: number;
  width: number;
  length: number;
  color: string;
  label: string;
  type: SpotType;
}

interface ParkingLine {
  id: string;
  points: [number, number][];
  color: string;
  width: number;
}

type SpotType = "standard" | "handicap" | "electric" | "moto";
type Tool = "select" | "spot" | "line" | "delete";

const SPOT_COLORS: Record<SpotType, string> = {
  standard: "#3b82f6",
  handicap: "#eab308",
  electric: "#22c55e",
  moto: "#f97316",
};

const SPOT_DEFAULTS: Record<SpotType, { width: number; length: number }> = {
  standard: { width: 2.5, length: 5 },
  handicap: { width: 3.3, length: 5 },
  electric: { width: 2.5, length: 5 },
  moto: { width: 1.2, length: 2.5 },
};

// --- Helpers ---

function getCentroid(points: [number, number][]): [number, number] {
  const lat = points.reduce((s, p) => s + p[0], 0) / points.length;
  const lng = points.reduce((s, p) => s + p[1], 0) / points.length;
  return [lat, lng];
}

function computeSpotCorners(spot: ParkingSpot): [number, number][] {
  const { center, rotation, width, length } = spot;
  const rad = (rotation * Math.PI) / 180;

  // Half-dimensions in meters
  const hw = width / 2;
  const hl = length / 2;

  // Local corners in meters (x = east, y = north)
  const corners = [
    [-hl, -hw],
    [-hl, hw],
    [hl, hw],
    [hl, -hw],
  ];

  // Conversion factors: meters -> degrees
  const mPerDegLat = 111320;
  const mPerDegLng = 111320 * Math.cos((center[0] * Math.PI) / 180);

  // Rotate in metric space, then convert to lat/lng
  return corners.map(([y, x]) => {
    const rx = x * Math.cos(rad) - y * Math.sin(rad);
    const ry = x * Math.sin(rad) + y * Math.cos(rad);
    return [
      center[0] + ry / mPerDegLat,
      center[1] + rx / mPerDegLng,
    ] as [number, number];
  });
}

// --- Search Bar ---

function SearchBar({ onSearch }: { onSearch: (lat: number, lng: number) => void }) {
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);

  const handleSearch = async () => {
    if (!query.trim()) return;
    setLoading(true);
    try {
      const res = await fetch(
        `https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(query)}&limit=1`
      );
      const data = await res.json();
      if (data.length > 0) {
        onSearch(parseFloat(data[0].lat), parseFloat(data[0].lon));
      }
    } catch {
      // silently fail
    }
    setLoading(false);
  };

  return (
    <div className="flex gap-1.5">
      <input
        type="text"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && handleSearch()}
        placeholder="Adresse..."
        className="px-2.5 py-1.5 bg-white/10 border border-white/20 rounded-md text-xs text-white placeholder-white/40 w-52 focus:outline-none focus:border-blue-400"
      />
      <button
        onClick={handleSearch}
        disabled={loading}
        className="px-3 py-1.5 bg-blue-600 hover:bg-blue-700 rounded-md text-xs font-medium text-white disabled:opacity-50 cursor-pointer"
      >
        {loading ? "..." : "Go"}
      </button>
    </div>
  );
}

// --- Map Fly To ---

function FlyTo({ center }: { center: [number, number] | null }) {
  const map = useMap();
  useEffect(() => {
    if (center) {
      map.flyTo(center, 19, { duration: 1.5 });
    }
  }, [center, map]);
  return null;
}

// --- Map Drag Controller ---

function DragController({
  tool,
  hasSelection,
  isPasting,
}: {
  tool: Tool;
  hasSelection: boolean;
  isPasting: boolean;
}) {
  const map = useMap();
  useEffect(() => {
    if (isPasting) {
      map.dragging.disable();
      map.getContainer().style.cursor = "copy";
    } else if (tool === "select" && !hasSelection) {
      map.dragging.enable();
      map.getContainer().style.cursor = "grab";
    } else if (tool === "select" && hasSelection) {
      map.dragging.enable();
      map.getContainer().style.cursor = "pointer";
    } else if (tool === "delete") {
      map.dragging.enable();
      map.getContainer().style.cursor = "not-allowed";
    } else {
      map.dragging.disable();
      map.getContainer().style.cursor = "crosshair";
    }
  }, [tool, hasSelection, isPasting, map]);
  return null;
}

// --- Drawing & Selection Handler ---

function DrawingHandler({
  tool,
  onAddSpot,
  onDeleteSpot,
  onSelectSpot,
  onPlacePending,
  onMovePending,
  isPasting,
  spots,
  lines,
  setLines,
  currentLinePoints,
  setCurrentLinePoints,
}: {
  tool: Tool;
  onAddSpot: (latlng: L.LatLng) => void;
  onDeleteSpot: (latlng: L.LatLng) => void;
  onSelectSpot: (latlng: L.LatLng) => void;
  onPlacePending: (latlng: L.LatLng) => void;
  onMovePending: (latlng: L.LatLng) => void;
  isPasting: boolean;
  spots: ParkingSpot[];
  lines: ParkingLine[];
  setLines: (l: ParkingLine[]) => void;
  currentLinePoints: [number, number][];
  setCurrentLinePoints: (p: [number, number][]) => void;
}) {
  useMapEvents({
    click(e) {
      if (isPasting) {
        onPlacePending(e.latlng);
        return;
      }
      if (tool === "spot") {
        onAddSpot(e.latlng);
      } else if (tool === "line") {
        setCurrentLinePoints([...currentLinePoints, [e.latlng.lat, e.latlng.lng]]);
      } else if (tool === "delete") {
        onDeleteSpot(e.latlng);
      } else if (tool === "select") {
        onSelectSpot(e.latlng);
      }
    },
    mousemove(e) {
      if (isPasting) {
        onMovePending(e.latlng);
      }
    },
    dblclick(e) {
      if (tool === "line" && currentLinePoints.length >= 2) {
        const newLine: ParkingLine = {
          id: `line-${Date.now()}`,
          points: [...currentLinePoints],
          color: "#ffffff",
          width: 3,
        };
        setLines([...lines, newLine]);
        setCurrentLinePoints([]);
      }
    },
  });

  return null;
}

// --- Spot Label Marker ---

function SpotLabel({ spot, selected }: { spot: ParkingSpot; selected: boolean }) {
  const icon = L.divIcon({
    className: "",
    html: `<div style="
      color: white;
      font-size: ${selected ? "12px" : "10px"};
      font-weight: 700;
      text-align: center;
      text-shadow: 0 1px 4px rgba(0,0,0,0.9);
      pointer-events: none;
      line-height: 1;
    ">${spot.label}</div>`,
    iconSize: [24, 14],
    iconAnchor: [12, 7],
  });

  return <Marker position={spot.center} icon={icon} interactive={false} />;
}

// --- Draggable Center Handle ---

function DragHandle({
  spot,
  onMove,
}: {
  spot: ParkingSpot;
  onMove: (id: string, lat: number, lng: number) => void;
}) {
  const icon = useMemo(
    () =>
      L.divIcon({
        className: "",
        html: `<div style="
        width: 14px; height: 14px;
        background: white;
        border: 3px solid ${spot.color};
        border-radius: 50%;
        box-shadow: 0 0 6px rgba(0,0,0,0.5);
        cursor: move;
      "></div>`,
        iconSize: [14, 14],
        iconAnchor: [7, 7],
      }),
    [spot.color]
  );

  return (
    <Marker
      position={spot.center}
      icon={icon}
      draggable
      eventHandlers={{
        dragend(e) {
          const latlng = e.target.getLatLng();
          onMove(spot.id, latlng.lat, latlng.lng);
        },
      }}
    />
  );
}

// --- Rotation Handle ---

function RotationHandle({
  spot,
  onRotate,
}: {
  spot: ParkingSpot;
  onRotate: (id: string, newRotation: number) => void;
}) {
  const map = useMap();

  // Position the rotation handle at the "top" edge of the spot
  const handlePos = useMemo(() => {
    const rad = (spot.rotation * Math.PI) / 180;
    const handleDist = (spot.length / 111320 / 2) * 1.6;
    const dLat = handleDist * Math.cos(rad);
    const dLng = handleDist * Math.sin(rad) / Math.cos((spot.center[0] * Math.PI) / 180);
    return [spot.center[0] + dLat, spot.center[1] + dLng] as [number, number];
  }, [spot]);

  const icon = useMemo(
    () =>
      L.divIcon({
        className: "",
        html: `<div style="
        width: 18px; height: 18px;
        background: #6366f1;
        border: 2px solid white;
        border-radius: 50%;
        cursor: grab;
        display: flex; align-items: center; justify-content: center;
        font-size: 11px; color: white; line-height: 1;
        box-shadow: 0 0 6px rgba(0,0,0,0.5);
      ">↻</div>`,
        iconSize: [18, 18],
        iconAnchor: [9, 9],
      }),
    []
  );

  return (
    <>
      {/* Line from center to rotation handle */}
      <Polyline
        positions={[spot.center, handlePos]}
        pathOptions={{ color: "#6366f1", weight: 2, dashArray: "4, 4", opacity: 0.6 }}
      />
      <Marker
        position={handlePos}
        icon={icon}
        draggable
        eventHandlers={{
          drag(e) {
            const latlng = e.target.getLatLng();
            const dx = latlng.lng - spot.center[1];
            const dy = latlng.lat - spot.center[0];
            let angle = (Math.atan2(dx * Math.cos((spot.center[0] * Math.PI) / 180), dy) * 180) / Math.PI;
            // Snap to 15° increments when close
            const snapped = Math.round(angle / 15) * 15;
            if (Math.abs(angle - snapped) < 4) angle = snapped;
            onRotate(spot.id, ((angle % 360) + 360) % 360);
          },
        }}
      />
    </>
  );
}

// --- Selection Properties Panel ---

function SelectionPanel({
  spot,
  onUpdate,
  onDelete,
  onDuplicate,
  onDeselect,
}: {
  spot: ParkingSpot;
  onUpdate: (updates: Partial<ParkingSpot>) => void;
  onDelete: () => void;
  onDuplicate: () => void;
  onDeselect: () => void;
}) {
  return (
    <div className="absolute top-4 right-4 z-[1000] bg-[#16213e]/95 backdrop-blur border border-white/15 rounded-xl p-3 w-56 space-y-3 shadow-2xl">
      {/* Header */}
      <div className="flex items-center justify-between">
        <span className="text-xs font-bold text-white">Place {spot.label}</span>
        <button
          onClick={onDeselect}
          className="w-5 h-5 rounded bg-white/10 hover:bg-white/20 text-white/60 text-[10px] cursor-pointer flex items-center justify-center"
        >
          ✕
        </button>
      </div>

      {/* Type */}
      <div>
        <label className="text-[10px] text-white/40 block mb-1">Type</label>
        <div className="flex gap-1">
          {(["standard", "handicap", "electric", "moto"] as SpotType[]).map((t) => (
            <button
              key={t}
              onClick={() =>
                onUpdate({ type: t, color: SPOT_COLORS[t] })
              }
              className={`flex-1 py-1 rounded text-[10px] font-medium cursor-pointer ${
                spot.type === t
                  ? "text-white"
                  : "bg-white/5 text-white/50 hover:bg-white/10"
              }`}
              style={spot.type === t ? { backgroundColor: SPOT_COLORS[t] } : undefined}
            >
              {t === "standard" ? "Std" : t === "handicap" ? "PMR" : t === "electric" ? "Elec" : "Moto"}
            </button>
          ))}
        </div>
      </div>

      {/* Rotation */}
      <div>
        <label className="text-[10px] text-white/40 block mb-1">Rotation</label>
        <div className="flex items-center gap-2">
          <input
            type="range"
            min="0"
            max="359"
            value={spot.rotation}
            onChange={(e) => onUpdate({ rotation: parseInt(e.target.value) })}
            className="flex-1 h-1 accent-indigo-500"
          />
          <span className="text-xs text-white/70 font-mono w-8 text-right">
            {Math.round(spot.rotation)}°
          </span>
        </div>
      </div>

      {/* Dimensions */}
      <div className="flex gap-2">
        <div className="flex-1">
          <label className="text-[10px] text-white/40 block mb-1">Larg. (m)</label>
          <input
            type="number"
            step="0.1"
            min="0.5"
            max="10"
            value={spot.width}
            onChange={(e) => onUpdate({ width: parseFloat(e.target.value) || spot.width })}
            className="w-full px-2 py-1 bg-white/10 border border-white/20 rounded text-xs text-white focus:outline-none focus:border-blue-400"
          />
        </div>
        <div className="flex-1">
          <label className="text-[10px] text-white/40 block mb-1">Long. (m)</label>
          <input
            type="number"
            step="0.1"
            min="0.5"
            max="15"
            value={spot.length}
            onChange={(e) => onUpdate({ length: parseFloat(e.target.value) || spot.length })}
            className="w-full px-2 py-1 bg-white/10 border border-white/20 rounded text-xs text-white focus:outline-none focus:border-blue-400"
          />
        </div>
      </div>

      {/* Label */}
      <div>
        <label className="text-[10px] text-white/40 block mb-1">Label</label>
        <input
          type="text"
          value={spot.label}
          onChange={(e) => onUpdate({ label: e.target.value })}
          className="w-full px-2 py-1 bg-white/10 border border-white/20 rounded text-xs text-white focus:outline-none focus:border-blue-400"
        />
      </div>

      {/* Actions */}
      <div className="flex gap-2 pt-1">
        <button
          onClick={onDuplicate}
          className="flex-1 py-1.5 bg-indigo-600/30 hover:bg-indigo-600/50 rounded text-[11px] text-indigo-200 font-medium cursor-pointer"
        >
          Dupliquer
        </button>
        <button
          onClick={onDelete}
          className="flex-1 py-1.5 bg-red-600/30 hover:bg-red-600/50 rounded text-[11px] text-red-300 font-medium cursor-pointer"
        >
          Supprimer
        </button>
      </div>
    </div>
  );
}

// --- Main Component ---

export default function ParkingDesigner() {
  const [tool, setTool] = useState<Tool>("spot");
  const [spotType, setSpotType] = useState<SpotType>("standard");
  const [spots, setSpots] = useState<ParkingSpot[]>([]);
  const [lines, setLines] = useState<ParkingLine[]>([]);
  const [flyTarget, setFlyTarget] = useState<[number, number] | null>(null);
  const [spotCounter, setSpotCounter] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [currentLinePoints, setCurrentLinePoints] = useState<[number, number][]>([]);
  const [selectedSpotId, setSelectedSpotId] = useState<string | null>(null);
  const [pendingSpot, setPendingSpot] = useState<ParkingSpot | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  const selectedSpot = spots.find((s) => s.id === selectedSpotId) || null;

  // Keyboard shortcuts
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      // Don't capture when typing in inputs
      if (e.target instanceof HTMLInputElement) return;

      if (e.key === "r" || e.key === "R") {
        if (selectedSpot) {
          // Rotate selected spot
          setSpots((prev) =>
            prev.map((s) =>
              s.id === selectedSpotId ? { ...s, rotation: (s.rotation + 15) % 360 } : s
            )
          );
        } else {
          setRotation((r) => (r + 15) % 360);
        }
      } else if (e.key === "Escape") {
        if (pendingSpot) {
          setPendingSpot(null);
        } else if (selectedSpotId) {
          setSelectedSpotId(null);
        } else {
          setTool("select");
        }
      } else if (e.key === "z" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        handleUndo();
      } else if (e.key === "Delete" || e.key === "Backspace") {
        if (selectedSpotId) {
          setSpots((prev) => prev.filter((s) => s.id !== selectedSpotId));
          setSelectedSpotId(null);
        }
      } else if (e.key === "1") {
        setTool("select");
        setCurrentLinePoints([]);
      } else if (e.key === "2") {
        setTool("spot");
        setCurrentLinePoints([]);
        setSelectedSpotId(null);
      } else if (e.key === "3") {
        setTool("line");
        setSelectedSpotId(null);
      } else if (e.key === "4") {
        setTool("delete");
        setCurrentLinePoints([]);
        setSelectedSpotId(null);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [spots, lines, selectedSpotId, selectedSpot]);

  const handleSearch = (lat: number, lng: number) => {
    setFlyTarget([lat, lng]);
  };

  const handleAddSpot = useCallback(
    (latlng: L.LatLng) => {
      const defaults = SPOT_DEFAULTS[spotType];
      const newSpot: ParkingSpot = {
        id: `spot-${Date.now()}`,
        center: [latlng.lat, latlng.lng],
        rotation,
        width: defaults.width,
        length: defaults.length,
        color: SPOT_COLORS[spotType],
        label: `${spotCounter}`,
        type: spotType,
      };
      setSpots((prev) => [...prev, newSpot]);
      setSpotCounter((c) => c + 1);
    },
    [spotType, rotation, spotCounter]
  );

  const handleDeleteSpot = useCallback(
    (latlng: L.LatLng) => {
      let closestId = "";
      let closestDist = Infinity;
      for (const spot of spots) {
        const dist = Math.hypot(spot.center[0] - latlng.lat, spot.center[1] - latlng.lng);
        if (dist < closestDist) {
          closestDist = dist;
          closestId = spot.id;
        }
      }
      let closestLineId = "";
      let closestLineDist = Infinity;
      for (const line of lines) {
        const c = getCentroid(line.points);
        const dist = Math.hypot(c[0] - latlng.lat, c[1] - latlng.lng);
        if (dist < closestLineDist) {
          closestLineDist = dist;
          closestLineId = line.id;
        }
      }

      if (closestDist < closestLineDist && closestId) {
        setSpots(spots.filter((s) => s.id !== closestId));
      } else if (closestLineId) {
        setLines(lines.filter((l) => l.id !== closestLineId));
      }
    },
    [spots, lines]
  );

  const handleSelectSpot = useCallback(
    (latlng: L.LatLng) => {
      // Find the closest spot within a reasonable distance
      let closestId = "";
      let closestDist = Infinity;
      for (const spot of spots) {
        const dist = Math.hypot(spot.center[0] - latlng.lat, spot.center[1] - latlng.lng);
        if (dist < closestDist) {
          closestDist = dist;
          closestId = spot.id;
        }
      }
      // Only select if click is reasonably close (within ~20m equivalent)
      const threshold = 0.0002;
      if (closestDist < threshold && closestId) {
        setSelectedSpotId(closestId);
      } else {
        setSelectedSpotId(null);
      }
    },
    [spots]
  );

  const handleMoveSpot = useCallback(
    (id: string, lat: number, lng: number) => {
      setSpots((prev) =>
        prev.map((s) => (s.id === id ? { ...s, center: [lat, lng] as [number, number] } : s))
      );
    },
    []
  );

  const handleRotateSpot = useCallback(
    (id: string, newRotation: number) => {
      setSpots((prev) =>
        prev.map((s) => (s.id === id ? { ...s, rotation: newRotation } : s))
      );
    },
    []
  );

  const handleUpdateSelectedSpot = useCallback(
    (updates: Partial<ParkingSpot>) => {
      if (!selectedSpotId) return;
      setSpots((prev) =>
        prev.map((s) => (s.id === selectedSpotId ? { ...s, ...updates } : s))
      );
    },
    [selectedSpotId]
  );

  const handleDuplicateSpot = useCallback(() => {
    if (!selectedSpot) return;
    // Create a ghost spot that follows the cursor
    const ghost: ParkingSpot = {
      ...selectedSpot,
      id: `spot-${Date.now()}`,
      label: `${spotCounter}`,
    };
    setPendingSpot(ghost);
    setSelectedSpotId(null);
  }, [selectedSpot, spotCounter]);

  const handlePlacePending = useCallback(
    (latlng: L.LatLng) => {
      if (!pendingSpot) return;
      const placed: ParkingSpot = {
        ...pendingSpot,
        id: `spot-${Date.now()}`,
        center: [latlng.lat, latlng.lng],
      };
      setSpots((prev) => [...prev, placed]);
      setSpotCounter((c) => c + 1);
      // Prepare next paste with incremented label
      setPendingSpot({
        ...pendingSpot,
        id: `spot-${Date.now() + 1}`,
        label: `${spotCounter + 1}`,
      });
    },
    [pendingSpot, spotCounter]
  );

  const handleMovePending = useCallback(
    (latlng: L.LatLng) => {
      if (!pendingSpot) return;
      setPendingSpot((prev) =>
        prev ? { ...prev, center: [latlng.lat, latlng.lng] } : null
      );
    },
    [pendingSpot]
  );

  const handleExport = async () => {
    if (!containerRef.current) return;
    const mapEl = containerRef.current.querySelector(".leaflet-container") as HTMLElement;
    if (!mapEl) return;
    // Temporarily deselect for clean export
    const prevSelected = selectedSpotId;
    setSelectedSpotId(null);
    // Wait a tick for re-render
    await new Promise((r) => setTimeout(r, 100));
    try {
      const dataUrl = await toPng(mapEl, {
        quality: 1,
        pixelRatio: 2,
        filter: (node) => {
          if (node instanceof HTMLElement && node.classList?.contains("leaflet-control-container")) {
            return false;
          }
          return true;
        },
      });
      const link = document.createElement("a");
      link.download = `parking-plan-${Date.now()}.png`;
      link.href = dataUrl;
      link.click();
    } catch {
      alert("Erreur lors de l'export");
    }
    setSelectedSpotId(prevSelected);
  };

  const handleUndo = () => {
    if (selectedSpotId) {
      setSelectedSpotId(null);
      return;
    }
    if (spots.length > 0) {
      setSpots((prev) => prev.slice(0, -1));
      setSpotCounter((c) => Math.max(1, c - 1));
    } else if (lines.length > 0) {
      setLines((prev) => prev.slice(0, -1));
    }
  };

  const handleClear = () => {
    setSpots([]);
    setLines([]);
    setSpotCounter(1);
    setSelectedSpotId(null);
  };

  const tools: { id: Tool; icon: string; label: string; key: string }[] = [
    { id: "select", icon: "↖", label: "Naviguer", key: "1" },
    { id: "spot", icon: "▬", label: "Place", key: "2" },
    { id: "line", icon: "╱", label: "Ligne", key: "3" },
    { id: "delete", icon: "✕", label: "Suppr.", key: "4" },
  ];

  const spotTypes: { id: SpotType; label: string }[] = [
    { id: "standard", label: "Std" },
    { id: "handicap", label: "PMR" },
    { id: "electric", label: "Elec" },
    { id: "moto", label: "Moto" },
  ];

  return (
    <div className="h-screen w-screen flex flex-col bg-[#0f0f23]">
      {/* Compact Header */}
      <div className="px-3 py-2 bg-[#16213e]/95 backdrop-blur border-b border-white/10 flex items-center gap-3 z-[1000]">
        <span className="text-sm font-bold text-white tracking-wide">PARKING</span>

        <div className="w-px h-6 bg-white/20" />
        <SearchBar onSearch={handleSearch} />

        <div className="w-px h-6 bg-white/20" />

        {/* Tools */}
        <div className="flex bg-white/5 rounded-md p-0.5 gap-0.5">
          {tools.map((t) => (
            <button
              key={t.id}
              onClick={() => {
                setTool(t.id);
                if (t.id !== "select") setSelectedSpotId(null);
                if (t.id !== "line") setCurrentLinePoints([]);
              }}
              className={`px-2.5 py-1 rounded text-xs font-medium transition-colors cursor-pointer ${
                tool === t.id
                  ? "bg-blue-600 text-white shadow-sm"
                  : "text-white/60 hover:text-white hover:bg-white/10"
              }`}
              title={`${t.label} (${t.key})`}
            >
              {t.icon} {t.label}
            </button>
          ))}
        </div>

        {/* Spot type selector */}
        {tool === "spot" && (
          <>
            <div className="w-px h-6 bg-white/20" />
            <div className="flex bg-white/5 rounded-md p-0.5 gap-0.5">
              {spotTypes.map((st) => (
                <button
                  key={st.id}
                  onClick={() => setSpotType(st.id)}
                  className={`px-2 py-1 rounded text-xs font-medium transition-colors cursor-pointer flex items-center gap-1 ${
                    spotType === st.id
                      ? "text-white shadow-sm"
                      : "text-white/60 hover:text-white hover:bg-white/10"
                  }`}
                  style={
                    spotType === st.id ? { backgroundColor: SPOT_COLORS[st.id] } : undefined
                  }
                >
                  <span
                    className="w-2 h-2 rounded-full inline-block"
                    style={
                      spotType !== st.id
                        ? { backgroundColor: SPOT_COLORS[st.id] }
                        : { backgroundColor: "white" }
                    }
                  />
                  {st.label}
                </button>
              ))}
            </div>

            {/* Rotation for new spots */}
            <div className="w-px h-6 bg-white/20" />
            <div className="flex items-center gap-1.5">
              <span className="text-[10px] text-white/40">Rot.</span>
              <button
                onClick={() => setRotation((r) => (r - 15 + 360) % 360)}
                className="w-6 h-6 rounded bg-white/10 hover:bg-white/20 text-white/80 text-xs cursor-pointer flex items-center justify-center"
              >
                ↶
              </button>
              <span className="text-xs text-white/70 w-8 text-center font-mono">
                {rotation}°
              </span>
              <button
                onClick={() => setRotation((r) => (r + 15) % 360)}
                className="w-6 h-6 rounded bg-white/10 hover:bg-white/20 text-white/80 text-xs cursor-pointer flex items-center justify-center"
              >
                ↷
              </button>
            </div>
          </>
        )}

        <div className="flex-1" />

        <span className="text-xs text-white/40 font-mono">{spots.length} places</span>

        <button
          onClick={handleUndo}
          className="px-2 py-1 bg-white/10 hover:bg-white/20 rounded text-xs text-white/70 cursor-pointer"
          title="Ctrl+Z"
        >
          Annuler
        </button>
        <button
          onClick={handleClear}
          className="px-2 py-1 bg-red-600/20 hover:bg-red-600/40 rounded text-xs text-red-300 cursor-pointer"
        >
          Vider
        </button>
        <button
          onClick={handleExport}
          className="px-3 py-1.5 bg-green-600 hover:bg-green-700 rounded-md text-xs font-bold text-white cursor-pointer"
        >
          Export PNG
        </button>
      </div>

      {/* Map */}
      <div ref={containerRef} className="flex-1 relative">
        <MapContainer
          center={[48.8566, 2.3522]}
          zoom={18}
          maxZoom={22}
          style={{ height: "100%", width: "100%" }}
          doubleClickZoom={false}
          scrollWheelZoom={true}
          zoomControl={false}
        >
          <TileLayer
            url="https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"
            attribution="Esri"
            maxZoom={22}
            maxNativeZoom={19}
          />

          <FlyTo center={flyTarget} />
          <DragController tool={tool} hasSelection={!!selectedSpotId} isPasting={!!pendingSpot} />

          <DrawingHandler
            tool={tool}
            onAddSpot={handleAddSpot}
            onDeleteSpot={handleDeleteSpot}
            onSelectSpot={handleSelectSpot}
            onPlacePending={handlePlacePending}
            onMovePending={handleMovePending}
            isPasting={!!pendingSpot}
            spots={spots}
            lines={lines}
            setLines={setLines}
            currentLinePoints={currentLinePoints}
            setCurrentLinePoints={setCurrentLinePoints}
          />

          {/* Render parking spots */}
          {spots.map((spot) => (
            <Polygon
              key={spot.id}
              positions={computeSpotCorners(spot)}
              pathOptions={{
                color: spot.id === selectedSpotId ? "#ffffff" : spot.color,
                fillColor: spot.color,
                fillOpacity: spot.id === selectedSpotId ? 0.55 : 0.4,
                weight: spot.id === selectedSpotId ? 3 : 2,
              }}
              eventHandlers={{
                click: (e) => {
                  if (tool === "select") {
                    L.DomEvent.stopPropagation(e);
                    setSelectedSpotId(spot.id);
                  }
                },
              }}
            />
          ))}

          {/* Labels */}
          {spots.map((spot) => (
            <SpotLabel
              key={`lbl-${spot.id}`}
              spot={spot}
              selected={spot.id === selectedSpotId}
            />
          ))}

          {/* Ghost spot (paste preview) */}
          {pendingSpot && (
            <>
              <Polygon
                positions={computeSpotCorners(pendingSpot)}
                pathOptions={{
                  color: pendingSpot.color,
                  fillColor: pendingSpot.color,
                  fillOpacity: 0.3,
                  weight: 2,
                  dashArray: "6, 4",
                }}
              />
              <SpotLabel spot={pendingSpot} selected={false} />
            </>
          )}

          {/* Selected spot handles */}
          {selectedSpot && tool === "select" && (
            <>
              <DragHandle spot={selectedSpot} onMove={handleMoveSpot} />
              <RotationHandle spot={selectedSpot} onRotate={handleRotateSpot} />
            </>
          )}

          {/* Lines */}
          {lines.map((line) => (
            <Polyline
              key={line.id}
              positions={line.points}
              pathOptions={{ color: line.color, weight: line.width }}
            />
          ))}

          {/* Preview line being drawn */}
          {currentLinePoints.length > 0 && (
            <Polyline
              positions={currentLinePoints}
              pathOptions={{
                color: "#ffffff",
                weight: 3,
                dashArray: "6, 8",
                opacity: 0.7,
              }}
            />
          )}

          {/* Dots for current line points */}
          {currentLinePoints.map((pt, i) => {
            const dotIcon = L.divIcon({
              className: "",
              html: `<div style="width:8px;height:8px;background:white;border-radius:50%;border:2px solid #3b82f6;"></div>`,
              iconSize: [8, 8],
              iconAnchor: [4, 4],
            });
            return (
              <Marker key={`dot-${i}`} position={pt} icon={dotIcon} interactive={false} />
            );
          })}
        </MapContainer>

        {/* Selection panel */}
        {selectedSpot && tool === "select" && (
          <SelectionPanel
            spot={selectedSpot}
            onUpdate={handleUpdateSelectedSpot}
            onDelete={() => {
              setSpots((prev) => prev.filter((s) => s.id !== selectedSpotId));
              setSelectedSpotId(null);
            }}
            onDuplicate={handleDuplicateSpot}
            onDeselect={() => setSelectedSpotId(null)}
          />
        )}

        {/* Paste mode banner */}
        {pendingSpot && (
          <div className="absolute top-4 left-1/2 -translate-x-1/2 z-[1000] bg-indigo-600/90 backdrop-blur rounded-lg px-4 py-2 text-xs text-white font-medium shadow-lg flex items-center gap-3">
            <span>Mode collage - cliquez pour placer | Esc = annuler</span>
          </div>
        )}

        {/* Floating help */}
        <div className="absolute bottom-4 left-4 z-[1000] bg-black/60 backdrop-blur rounded-lg px-3 py-2 text-[11px] text-white/60 space-y-0.5">
          <div>
            {pendingSpot
              ? "Cliquez pour coller la place | Cliquez plusieurs fois pour dupliquer en serie | Esc = terminer"
              : tool === "spot"
                ? "Cliquez pour placer une place | R = rotation"
                : tool === "line"
                  ? "Cliquez pour tracer | Double-clic = terminer"
                  : tool === "select"
                    ? selectedSpotId
                      ? "Glissez le point blanc pour deplacer | Glissez ↻ pour pivoter"
                      : "Cliquez sur une place pour la selectionner"
                    : "Cliquez pour supprimer un element"}
          </div>
          <div className="text-white/30">
            1-4 = outils | R = rotation | Suppr = supprimer | Esc = deselectionner
          </div>
        </div>
      </div>
    </div>
  );
}
