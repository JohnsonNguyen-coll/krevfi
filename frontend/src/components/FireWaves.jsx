import GradientWaves from '../vendor/react-bits/GradientWaves.jsx';

export function FireWaves() {
  return <div className="hero-waves" aria-hidden="true">
    <GradientWaves
      horizonColor="#581521"
      waveColor="#ff661e"
      crestColor="#ffdb92"
      speed={1.25}
      amplitude={3.1}
      waveScale={0.72}
      waveRatio={1.1}
      swell={42}
      turbulence={28}
      tilt={72}
      fogDepth={18}
      lightAngle={130}
      sheen={0.72}
      brightness={1.6}
      grain={0.08}
      intro={false}
      mouseInteraction={false}
      swellOnClick={false}
      quality="low"
      dpr={0.75}
    />
  </div>;
}
