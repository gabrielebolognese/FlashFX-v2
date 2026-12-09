import { create } from 'zustand';

// B93 Generate Sound modal launcher (Media Pool > Audio > Generate Sound, or the pool's context menu).

interface GenerateSoundState {
  open: boolean;
  show: () => void;
  close: () => void;
}

export const useGenerateSoundStore = create<GenerateSoundState>((set) => ({
  open: false,
  show: () => set({ open: true }),
  close: () => set({ open: false }),
}));
