import { LOGO_AVATAR_ART } from "@ella/core";
import { memo, useId } from "react";
import { Defs, G, Path, RadialGradient, Stop } from "react-native-svg";

export const LogoAvatarBody = memo(function LogoAvatarBody({ accent }: { accent?: string }) {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  return (
    <G>
      <Defs>
        {LOGO_AVATAR_ART.map(({ cx, cy, colors }, index) => (
          <RadialGradient key={index} id={`ella-art-${id}-${index}`} cx={cx} cy={cy} r="88%">
            <Stop stopColor={colors[0]} />
            <Stop offset=".53" stopColor={colors[1]} />
            <Stop offset="1" stopColor={colors[2]} />
          </RadialGradient>
        ))}
      </Defs>
      {LOGO_AVATAR_ART.map(({ path }, index) => (
        <Path
          key={index}
          d={path}
          fill={`url(#ella-art-${id}-${index})`}
          stroke={index === 0 ? accent : undefined}
          strokeOpacity={index === 0 && accent ? 0.55 : undefined}
        />
      ))}
    </G>
  );
});
