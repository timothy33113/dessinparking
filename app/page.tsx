"use client";

import dynamic from "next/dynamic";

const ParkingDesigner = dynamic(
  () => import("./components/ParkingDesigner"),
  { ssr: false }
);

export default function Home() {
  return <ParkingDesigner />;
}
