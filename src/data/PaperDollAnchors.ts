import type { Dir8 } from './types';

export interface PaperDollAnchor {
  dir: Dir8;
  name: 'E' | 'SE' | 'S' | 'SW' | 'W' | 'NW' | 'N' | 'NE';
  /** Offset from (rx, bodyTopY + bodyH * 0.56) to the hero's hand socket (vpx) */
  handDx: number;
  handDy: number;
  /**
   * Offset from the hand socket to the trimmed sword sprite center (vpx),
   * placing the hilt (not the blade center) directly inside the hero's hand.
   */
  hiltOx: number;
  hiltOy: number;
  /** Horizontal offset for trimmed hair/scarf centering so the scarf trails naturally */
  hairDx: number;
  /** Horizontal offset for trimmed cape centering so the cloak billows behind */
  capeDx: number;
  /** True when the sword should render behind the hero's body (NW, N, NE) */
  behindBody: boolean;
}

/**
 * Per-direction paper-doll anchors derived from the 64x64 hero layer sheets
 * at uniform heroScale = 38 / bodySouthIdleBounds.sh (~0.717) and
 * swordScale = heroScale * 0.72 (~0.516).
 */
export const PAPER_DOLL_ANCHORS: Record<Dir8, PaperDollAnchor> = {
  0: {
    dir: 0,
    name: 'E',
    handDx: -5,
    handDy: 6,
    hiltOx: 8,
    hiltOy: -4,
    hairDx: -3.2,
    capeDx: -4.3,
    behindBody: false,
  },
  1: {
    dir: 1,
    name: 'SE',
    handDx: -7,
    handDy: 5,
    hiltOx: 6,
    hiltOy: 3,
    hairDx: -2.2,
    capeDx: -2.2,
    behindBody: false,
  },
  2: {
    dir: 2,
    name: 'S',
    handDx: -9,
    handDy: 4,
    hiltOx: 4,
    hiltOy: 3,
    hairDx: 0,
    capeDx: 0,
    behindBody: false,
  },
  3: {
    dir: 3,
    name: 'SW',
    handDx: 7,
    handDy: 5,
    hiltOx: -6,
    hiltOy: 3,
    hairDx: 3.2,
    capeDx: 1.8,
    behindBody: false,
  },
  4: {
    dir: 4,
    name: 'W',
    handDx: 4,
    handDy: 6,
    hiltOx: -6,
    hiltOy: -3,
    hairDx: 2.9,
    capeDx: 4.3,
    behindBody: false,
  },
  5: {
    dir: 5,
    name: 'NW',
    handDx: 2,
    handDy: 7,
    hiltOx: -5,
    hiltOy: -4,
    hairDx: 2.2,
    capeDx: 3.6,
    behindBody: true,
  },
  6: {
    dir: 6,
    name: 'N',
    handDx: 7,
    handDy: 7,
    hiltOx: 2,
    hiltOy: -5,
    hairDx: 0,
    capeDx: 0,
    behindBody: true,
  },
  7: {
    dir: 7,
    name: 'NE',
    handDx: 5,
    handDy: 6,
    hiltOx: 4,
    hiltOy: -5,
    hairDx: -2.2,
    capeDx: -3.6,
    behindBody: true,
  },
};
