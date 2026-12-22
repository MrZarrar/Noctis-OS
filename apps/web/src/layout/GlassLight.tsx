import { useCallback, useEffect, useRef } from "react";

import ribbons from "./ribbons.svg?no-inline";
import { glassInteractions } from "./glass-motion.js";
import lens from "./lens.svg?no-inline";
import { useGlassMotion } from "./useGlassMotion.js";
import "./glass.css";

export function GlassLight({ presence }: { presence: boolean }): JSX.Element {
  const light = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = light.current?.closest<HTMLElement>(".noctis-personal");
    return root ? glassInteractions(root) : undefined;
  }, []);
  useGlassMotion(
    useCallback((seconds: number) => {
      const x = Math.sin(seconds * 0.134) * 8;
      const y = Math.sin(seconds * 0.19) * 5;
      if (light.current)
        light.current.style.transform = `translate3d(${x.toFixed(2)}%, ${y.toFixed(2)}%, 0)`;
    }, []),
  );

  return (
    <div className="glass-sky" data-presence={presence} aria-hidden>
      <div ref={light} style={{ backgroundImage: `url(${ribbons})` }} />
      <svg width="0" height="0">
        <defs>
          {/* Leave room for displaced samples outside short, sticky headers. */}
          <filter
            id="noctis-lens"
            x="-40%"
            y="-40%"
            width="180%"
            height="180%"
            colorInterpolationFilters="sRGB"
          >
            <feGaussianBlur
              in="SourceGraphic"
              stdDeviation="17"
              edgeMode="duplicate"
              result="frost"
            />
            <feImage
              href={lens}
              preserveAspectRatio="none"
              x="0"
              y="0"
              width="100%"
              height="100%"
              result="rim"
            />
            <feDisplacementMap
              in="frost"
              in2="rim"
              scale="52"
              xChannelSelector="R"
              yChannelSelector="G"
            />
          </filter>
        </defs>
      </svg>
    </div>
  );
}
