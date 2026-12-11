import { useEffect, useRef } from "react";
import L from "leaflet";
import type { Map as LeafletMap, Marker } from "leaflet";
import "leaflet/dist/leaflet.css";

type LocationPickerProps = {
  latitude: number;
  longitude: number;
  onChange: (latitude: number, longitude: number) => void;
};

export default function LocationPicker({ latitude, longitude, onChange }: LocationPickerProps) {
  const elementRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<LeafletMap | null>(null);
  const markerRef = useRef<Marker | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    if (!elementRef.current) return;

    const map = L.map(elementRef.current, { scrollWheelZoom: false }).setView([latitude, longitude], 16);
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>'
    }).addTo(map);

    const marker = L.marker([latitude, longitude], {
      draggable: true,
      icon: L.divIcon({
        className: "mtaa-map-marker-wrap",
        html: '<span class="mtaa-map-marker" aria-hidden="true"></span>',
        iconSize: [26, 34],
        iconAnchor: [13, 33]
      })
    }).addTo(map);

    const publishPosition = () => {
      const point = marker.getLatLng();
      onChangeRef.current(point.lat, point.lng);
    };
    const placeMarker = (event: L.LeafletMouseEvent) => {
      marker.setLatLng(event.latlng);
      publishPosition();
    };

    marker.on("dragend", publishPosition);
    map.on("click", placeMarker);
    mapRef.current = map;
    markerRef.current = marker;
    const frame = window.requestAnimationFrame(() => map.invalidateSize());

    return () => {
      window.cancelAnimationFrame(frame);
      marker.off("dragend", publishPosition);
      map.off("click", placeMarker);
      map.remove();
      mapRef.current = null;
      markerRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    const marker = markerRef.current;
    if (!map || !marker || !Number.isFinite(latitude) || !Number.isFinite(longitude)) return;

    const point = L.latLng(latitude, longitude);
    marker.setLatLng(point);
    if (!map.getBounds().contains(point)) map.panTo(point);
  }, [latitude, longitude]);

  return (
    <div className="incident-location-picker">
      <div ref={elementRef} className="incident-location-map" role="application" aria-label="Map for setting the incident location" />
      <p>Tap the map or drag the pin to the incident. Coordinates update automatically.</p>
      <small>Map area tiles load from OpenStreetMap. © OpenStreetMap contributors.</small>
    </div>
  );
}
