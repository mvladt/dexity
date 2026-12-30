import { Disclosure, Flex, Link, Text } from '@gravity-ui/uikit';
import type { Source } from '../services/citations';

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

export function ExternalLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Link href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </Link>
  );
}

export function PageLink({ url, title }: { url: string; title: string }) {
  return (
    <Text ellipsis title={title || url}>
      <ExternalLink href={url}>{title ? `${hostOf(url)} — ${title}` : hostOf(url)}</ExternalLink>
    </Text>
  );
}

// Длинный список сворачиваем; прятать за «Ещё» одну строку незачем.
const VISIBLE = 4;

function Numbered({ sources }: { sources: Source[] }) {
  return sources.map(({ n, url, title }) => (
    <Flex key={url} gap="spacing-2">
      <Text color="secondary" whiteSpace="nowrap">
        [{n}]
      </Text>
      <PageLink url={url} title={title} />
    </Flex>
  ));
}

export function Sources({ sources }: { sources: Source[] }) {
  const visible = sources.length > VISIBLE + 1 ? VISIBLE : sources.length;
  return (
    <Flex direction="column" gap="spacing-1" minWidth="0">
      <Text variant="subheader-1">Источники</Text>
      <Numbered sources={sources.slice(0, visible)} />
      {visible < sources.length && (
        <Disclosure summary={`Ещё ${sources.length - visible}`}>
          <Flex direction="column" gap="spacing-1" paddingBlockStart="spacing-1">
            <Numbered sources={sources.slice(visible)} />
          </Flex>
        </Disclosure>
      )}
    </Flex>
  );
}
