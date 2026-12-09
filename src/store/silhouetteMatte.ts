import { create } from 'zustand';

// B97 Create Silhouette Matte modal launcher (Inspector > Video, or the clip's Video context submenu).

interface SilhouetteMatteState {
  open: boolean;
  layerId: string | null;
  show: (layerId: string) => void;
  close: () => void;
}

export const useSilhouetteMatteStore = create<SilhouetteMatteState>((set) => ({
  open: false,
  layerId: null,
  show: (layerId) => set({ open: true, layerId }),
  close: () => set({ open: false, layerId: null }),
}));
