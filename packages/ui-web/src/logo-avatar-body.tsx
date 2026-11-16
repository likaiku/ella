import { LOGO_AVATAR_ART } from "@ella/core";
import type { ReactNode } from "react";
import { memo } from "react";

export const LogoAvatarBody = memo(function LogoAvatarBody({
  id,
  shellAnimation,
  accent,
}: {
  id: string;
  shellAnimation?: ReactNode;
  accent?: string;
}) {
  return (
    <g className="logo-avatar-art">
      <defs>
        {LOGO_AVATAR_ART.map(({ cx, cy, colors }, index) => (
          <radialGradient key={index} id={`ella-art-${id}-${index}`} cx={cx} cy={cy} r="88%">
            <stop stopColor={colors[0]} />
            <stop offset=".53" stopColor={colors[1]} />
            <stop offset="1" stopColor={colors[2]} />
          </radialGradient>
        ))}
      </defs>
      {LOGO_AVATAR_ART.map(({ path }, index) => (
        <path
          key={index}
          d={path}
          fill={`url(#ella-art-${id}-${index})`}
          stroke={index === 0 ? accent : undefined}
          strokeOpacity={index === 0 && accent ? 0.55 : undefined}
        >
          {index === 0 ? shellAnimation : null}
        </path>
      ))}
    </g>
  );
});
