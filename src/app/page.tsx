"use client";

import React from "react";
import dynamic from "next/dynamic";
import { useDeviceLayout } from "@/hooks/useDeviceLayout";
import { useCloudSync } from "@/hooks/useCloudSync";
import { useSettingsSync } from "@/hooks/useSettingsSync";
import { useFormLibrarySync } from "@/hooks/useFormLibrarySync";
import { useOpenedOnce } from "@/hooks/useOpenedOnce";
import { QualityOfLifeModal } from "@/components/settings/QualityOfLifeModal";
import { AiKeysModal } from "@/components/settings/AiKeysModal";
import { WorkspaceManagerDrawer } from "@/components/workspaces/WorkspaceManagerDrawer";
import { UpgradeModal } from "@/components/shared/UpgradeModal";
import { ProWaitlistModal } from "@/components/shared/ProWaitlistModal";
import { ExportDeliverableModal } from "@/components/plan/ExportDeliverableModal";
import { TopStatusBar } from "@/components/shared/TopStatusBar";
import { useWorkspaceStore } from "@/store/useWorkspaceStore";
import { useLibraryStore } from "@/store/useLibraryStore";
import { useMarketStore } from "@/store/useMarketStore";
import { useFormsLibraryStore } from "@/store/useFormsLibraryStore";
import { useFormulaCreatorStore } from "@/store/useFormulaCreatorStore";
import { SpatialCanvas } from "@/components/desktop/SpatialCanvas";
import { FloatingHudDock } from "@/components/desktop/FloatingHudDock";
import { TacticalCardStack } from "@/components/mobile/TacticalCardStack";
import { ThumbZoneBar } from "@/components/mobile/ThumbZoneBar";
import { MobileBottomSheet } from "@/components/mobile/MobileBottomSheet";
import { LandingOverlay } from "@/components/landing/LandingOverlay";
import { useLandingStore } from "@/store/useLandingStore";
import { OnboardingTour } from "@/components/onboarding/OnboardingTour";
import { useGlobalShortcuts } from "@/hooks/useGlobalShortcuts";
import { CommandPalette } from "@/components/shared/CommandPalette";
import { CardActionsMenu } from "@/components/shared/CardActionsMenu";
import { Toaster } from "@/components/shared/Toaster";
import { WorkspaceTabsBar } from "@/components/workspaces/WorkspaceTabsBar";
import { ShortcutsGuideModal } from "@/components/shared/ShortcutsGuideModal";
import { CloudLoadingSkeleton } from "@/components/shared/CloudLoadingSkeleton";
import { SITE_DESCRIPTION, SITE_TAGLINE, LEGAL_LINKS } from "@/lib/site";
import { useCollabRoom } from "@/lib/collab/useCollabRoom";
import { useSubscriptionSync } from "@/lib/billing/subscriptionClient";
import { usePlanEnforcement } from "@/lib/billing/entitlements";
import { VoiceRoomBar } from "@/components/collab/VoiceRoomBar";
import { ScreenShareDock } from "@/components/nodes/ScreenShareNode";
import { CollabVideoStrip } from "@/components/collab/CollabVideoStrip";
import { useSocialSync } from "@/lib/social/useSocialSync";
import { UsernameSetupModal } from "@/components/social/UsernameSetupModal";
import { FriendsModal } from "@/components/social/FriendsModal";
import { ShareWorkspaceModal } from "@/components/social/ShareWorkspaceModal";
import { CardPermissionsModal } from "@/components/social/CardPermissionsModal";
import { ShareFormModal } from "@/components/forms/ShareFormModal";
import { EmptyWorkspaceStarter } from "@/components/shared/EmptyWorkspaceStarter";
import { UnifiedAlertsBar } from "@/components/cde/UnifiedAlertsBar";
import { WorkspaceChatPanel } from "@/components/cde/WorkspaceChatPanel";
import { useCdeSync } from "@/lib/cde/useCdeSync";
import { CommentsDrawer } from "@/components/comments/CommentsDrawer";
import { ActivityPanel } from "@/components/activity/ActivityPanel";
import { useCommentsSync } from "@/lib/comments/useCommentsSync";
import { useExternalCalendarReturn } from "@/lib/calendar/calendarReturn";
import { useCalendarStore } from "@/store/useCalendarStore";
import { useNodeAutoFillOnConnect } from "@/lib/forms/nodeFillActions";

// Paneles pesados (Oráculo con Markdown + KaTeX, Biblioteca y Arena): fuera del
// JavaScript inicial. Se descargan la primera vez que se abren.
const OracleModal = dynamic(
  () => import("@/components/shared/OracleModal").then((m) => m.OracleModal),
  { ssr: false }
);
const LibraryDrawer = dynamic(
  () => import("@/components/library/LibraryDrawer").then((m) => m.LibraryDrawer),
  { ssr: false }
);
// Librería de fichas y auto-llenado IA: se descargan la primera vez que se abren.
const FormsLibraryModal = dynamic(
  () => import("@/components/forms/FormsLibraryModal").then((m) => m.FormsLibraryModal),
  { ssr: false }
);
const AutoFillModal = dynamic(
  () => import("@/components/forms/AutoFillModal").then((m) => m.AutoFillModal),
  { ssr: false }
);
// «Nueva fórmula» (plantillas + generación con IA): se descarga la primera vez que se abre.
const FormulaCreatorModal = dynamic(
  () => import("@/components/math/FormulaCreatorModal").then((m) => m.FormulaCreatorModal),
  { ssr: false }
);
// Calendarios externos (Google / Microsoft: extractor de fechas, .ics y conexión directa): al abrirse por 1.ª vez.
const CalendarSyncModal = dynamic(
  () => import("@/components/calendar/CalendarSyncModal").then((m) => m.CalendarSyncModal),
  { ssr: false }
);
const ArenaModal = dynamic(
  () => import("@/components/arena/ArenaModal").then((m) => m.ArenaModal),
  { ssr: false }
);

export default function AndrosWorkspacePage() {
  const { isMobile, isMounted } = useDeviceLayout();
  // Login con Google + guardado automático en Supabase (no hace nada en modo local).
  useCloudSync();
  // Ajustes de comodidad: localStorage + perfil de Supabase.
  useSettingsSync();
  // Librería de fichas replicables: localStorage + perfil de Supabase.
  useFormLibrarySync();
  // (Sprint 21) Plan de la cuenta (Básico / Pro) y sus límites en la interfaz.
  useSubscriptionSync();
  usePlanEnforcement();
  // Sala en vivo: voz, presencia, cursores, pantalla compartida y edición simultánea.
  useCollabRoom();
  // @usuario y amistades (espacios compartidos).
  useSocialSync();
  // Comentarios del tablero y roles de los miembros del espacio abierto.
  useCommentsSync();
  // (Sprint 18) CDE: áreas de trabajo, personas y chat del lienzo.
  useCdeSync();
  // Vuelta de «Conectar Google Calendar» o «Conectar cuenta de Microsoft» (token temporal en esta pestaña).
  useExternalCalendarReturn();
  // (Sprint 24) Al conectar por primera vez una ficha vacía, se llena con los datos del nodo (sin IA).
  useNodeAutoFillOnConnect();
  const showLanding = useLandingStore((s) => s.phase !== "workspace");
  const oracleOpen = useWorkspaceStore((s) => s.isOracleModalOpen);
  const libraryMounted = useOpenedOnce(useLibraryStore((s) => s.open));
  const arenaMounted = useOpenedOnce(useMarketStore((s) => s.arenaOpen));
  const formsMounted = useOpenedOnce(useFormsLibraryStore((s) => s.libraryOpen));
  const autofillMounted = useOpenedOnce(useFormsLibraryStore((s) => s.autofillOpen));
  const formulaMounted = useOpenedOnce(useFormulaCreatorStore((s) => s.open));
  const calendarMounted = useOpenedOnce(useCalendarStore((s) => s.open));
  // ⌘K / Ctrl+K (paleta) en todas partes; atajos de letra solo en escritorio.
  useGlobalShortcuts(!isMobile);

  if (!isMounted) {
    // HTML del servidor: retícula vacía + texto legible para buscadores y
    // lectores de pantalla (el mismo mensaje que muestra la portada).
    return (
      <div className="w-screen h-screen canvas-grid">
        <main className="sr-only">
          <h1>Andros: {SITE_TAGLINE}</h1>
          <p>{SITE_DESCRIPTION}</p>
          <nav aria-label="Información legal">
            {LEGAL_LINKS.map((l) => (
              <a key={l.href} href={l.href}>
                {l.label}
              </a>
            ))}
          </nav>
        </main>
      </div>
    );
  }

  return (
    <div className="relative w-full min-h-screen overflow-hidden">
      <WorkspaceTabsBar isMobile={isMobile} />
      <TopStatusBar isMobile={isMobile} />
      <VoiceRoomBar isMobile={isMobile} />
      <CollabVideoStrip />
      <QualityOfLifeModal />
      <AiKeysModal />
      <WorkspaceManagerDrawer />
      {arenaMounted && <ArenaModal />}
      {libraryMounted && <LibraryDrawer />}
      {formsMounted && <FormsLibraryModal />}
      {autofillMounted && <AutoFillModal />}
      {formulaMounted && <FormulaCreatorModal />}
      <UpgradeModal />
      <ProWaitlistModal />
      <ExportDeliverableModal />
      <FriendsModal />
      <ShareWorkspaceModal />
      <CardPermissionsModal />
      <ShareFormModal />
      <CommentsDrawer />
      <ActivityPanel />
      <WorkspaceChatPanel />
      {calendarMounted && <CalendarSyncModal />}
      <UsernameSetupModal />

      {isMobile ? (
        /* MODO TELÉFONO (< 768px): Tactile Deck & Bottom Sheet Mode */
        <>
          <TacticalCardStack />
          <ThumbZoneBar />
          <MobileBottomSheet />
          <ScreenShareDock />
        </>
      ) : (
        /* MODO COMPUTADORA (>= 768px): Spatial Infinite Canvas Mode */
        <>
          <SpatialCanvas />
          <FloatingHudDock />
          <EmptyWorkspaceStarter variant="canvas" />
          {/* Alerta unificada de IA: descuadres + reportes a @IA, sin duplicados */}
          <UnifiedAlertsBar variant="floating" />
        </>
      )}

      {/* Oráculo IA: Estudio a pantalla completa (chat + documento) en PC y móvil */}
      {oracleOpen && <OracleModal />}

      {/* Esqueleto mientras se descarga el lienzo guardado en la nube */}
      <CloudLoadingSkeleton isMobile={isMobile} />

      {/* Paleta de comandos (⌘K) y avisos con «Deshacer» */}
      <CommandPalette />
      <CardActionsMenu />
      <Toaster />
      <ShortcutsGuideModal />

      {/* Tutorial de inicio de 4 pasos: solo para cada cuenta nueva (o que aún no lo hizo); se repite desde ⋯, ? o ⌘K */}
      <OnboardingTour isMobile={isMobile} />

      {/* Portada: entrada para quien no tiene sesión, o al pulsar el logo de Andros */}
      {showLanding && <LandingOverlay isMobile={isMobile} />}
    </div>
  );
}
