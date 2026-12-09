import { create } from 'zustand';

// B98 Bake Flow Frames modal launcher (Inspector > Video, or the clip's Video context submenu).

interface FlowBakeModalState {
  open: boolean;
  layerId: string | null;
  show: (layerId: string) => void;
  close: () => void;
}

export const useFlowBakeStore = create<FlowBakeModalState>((set) => ({
  open: false,
  layerId: null,
  show: (layerId) => set({ open: true, layerId }),
  close: () => set({ open: false, layerId: null }),
}));
