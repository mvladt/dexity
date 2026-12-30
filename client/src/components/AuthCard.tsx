import { Flex, Text } from '@gravity-ui/uikit';
import { Logo } from './Logo';

interface Props {
  title: string;
  description: React.ReactNode;
  children: React.ReactNode;
}

export function AuthCard({ title, description, children }: Props) {
  return (
    <Flex direction="column" alignItems="center" justifyContent="center" height="100%">
      <Flex direction="column" gap="spacing-6" width="100%" maxWidth="380px" paddingInline="spacing-6">
        <Flex direction="column" alignItems="center" gap="spacing-3" className="dx-auth-brand">
          <Logo size="xl" />
          <Text variant="display-1" as="h1">
            {title}
          </Text>
          <Text variant="body-2" color="secondary">
            {description}
          </Text>
        </Flex>
        {children}
      </Flex>
    </Flex>
  );
}
