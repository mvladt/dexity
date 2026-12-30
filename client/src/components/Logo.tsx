import { Avatar, type AvatarProps } from '@gravity-ui/uikit';

export function Logo({ size }: { size: AvatarProps['size'] }) {
  return <Avatar text="D" theme="brand" shape="square" size={size} aria-label="Dexity" />;
}
