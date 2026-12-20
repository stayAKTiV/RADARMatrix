import type { CSSProperties } from "react";

/**
 * Vendored NeuralBrain component (canvas 2D).
 *
 * Ported from https://framer.com/m/NeuralBrain-M6iuCB.js@dZBfieHBLCQvZdQ9YpK1.
 * Every prop is optional and falls back to the value in getResolvedProps().
 */
export interface NeuralBrainProps {
  style?: CSSProperties;
  backgroundColor?: string;
  particleColor?: string;
  brainScale?: number;
  nodeSize?: number;
  nodeBrightness?: number;
  lineBrightness?: number;
  lineWidth?: number;
  pulseLineWidthMult?: number;
  pulseColor?: string;
  connectionDensity?: number;
  meshOpacity?: number;
  meshColor?: string;
  edgeGlow?: number;
  dissolveAmount?: number;
  dissolveCenter?: number;
  dissolveWidth?: number;
  densifyAmount?: number;
  enterAnimEnabled?: boolean;
  enterAnimDuration?: number;
  snapBackEnabled?: boolean;
  pointJitter?: number;
  dragSensitivity?: number;
  dragInertia?: number;
  autoRotation?: boolean;
  autoRotationSpeed?: number;
  hoverRadius?: number;
  hoverStrength?: number;
  pulseEnabled?: boolean;
  pulseInterval?: number;
  pulseSpeed?: number;
  pulseBrightness?: number;
  backgroundParticleCount?: number;
}

export default function NeuralBrain(props: NeuralBrainProps): JSX.Element;
