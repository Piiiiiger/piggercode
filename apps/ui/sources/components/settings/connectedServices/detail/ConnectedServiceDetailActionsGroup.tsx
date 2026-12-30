import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';

import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { t } from '@/text';
import { Icon } from '@/components/ui/icons/Icon';

type TokenKind = 'access-token' | 'api-key' | 'setup-token' | 'endpoint' | null;

function describeTokenAction(tokenKind: TokenKind): Readonly<{ title: string; subtitle: string }> {
  switch (tokenKind) {
    case 'setup-token':
      return {
        title: t('connectedServices.detail.connectSetupTokenTitle'),
        subtitle: t('connectedServices.detail.connectSetupTokenSubtitle'),
      };
    case 'access-token':
      return {
        title: t('connectedServices.detail.connectAccessTokenTitle'),
        subtitle: t('connectedServices.detail.connectAccessTokenSubtitle'),
      };
    case 'endpoint':
      return {
        title: t('connectedServices.thirdParty.addTitle'),
        subtitle: t('connectedServices.overview.methodEndpoint'),
      };
    default:
      return {
        title: t('connectedServices.detail.connectApiKeyTitle'),
        subtitle: t('connectedServices.detail.connectApiKeySubtitle'),
      };
  }
}

export const ConnectedServiceDetailActionsGroup = React.memo(function ConnectedServiceDetailActionsGroup(props: Readonly<{
  supportsOauth: boolean;
  oauthAddActionModes?: ReadonlyArray<'device' | 'paste' | 'browser'>;
  oauthAddActionTitle?: string;
  oauthPasteSubtitle?: string;
  supportsToken: boolean;
  tokenKind: TokenKind;
  tokenSetupUrl?: string | null;
  onAddOauthProfile: (method: 'device' | 'paste' | 'browser' | null) => void;
  onConnectToken: () => void;
  onOpenTokenSetupUrl: (url: string) => void;
}>) {
  const { theme } = useUnistyles();
  const oauthModes = props.oauthAddActionModes ?? [];
  const showExplicitOauthModes = oauthModes.length > 0;
  const singleOauthMode: 'device' | 'paste' | 'browser' | null = oauthModes[0] ?? null;
  const tokenSetupUrl = props.tokenSetupUrl ?? null;
  const tokenTexts = describeTokenAction(props.tokenKind);

  return (
    <ItemGroup title={t('connectedServices.detail.actionsGroupTitle')}>
      {props.supportsToken ? (
        <Item
          testID="connected-services-action:connect-token"
          title={tokenTexts.title}
          subtitle={tokenTexts.subtitle}
          icon={<Icon name="key" size={20} color={theme.colors.accent.blue} />}
          onPress={props.onConnectToken}
        />
      ) : null}
      {props.tokenKind === 'access-token' && tokenSetupUrl ? (
        <Item
          testID="connected-services-action:open-github-token-template"
          title={t('connectedServices.detail.openGithubTokenTemplateTitle')}
          subtitle={t('connectedServices.detail.openGithubTokenTemplateSubtitle')}
          icon={<Icon name="arrow-square-out" size={20} color={theme.colors.accent.blue} />}
          onPress={() => props.onOpenTokenSetupUrl(tokenSetupUrl)}
        />
      ) : null}
      {props.supportsOauth ? (
        <>
          {showExplicitOauthModes ? (
            oauthModes.map((mode) => {
              const titleKey =
                mode === 'device'
                  ? t('connectedServices.detail.addOauthProfileDeviceTitle')
                  : mode === 'paste'
                    ? t('connectedServices.detail.addOauthProfilePasteTitle')
                    : t('connectedServices.detail.addOauthProfileBrowserTitle');
              const subtitleKey =
                mode === 'device'
                  ? t('connectedServices.detail.addOauthProfileDeviceSubtitle')
                  : mode === 'paste'
                    ? props.oauthPasteSubtitle ?? t('connectedServices.detail.addOauthProfilePasteSubtitle')
                    : t('connectedServices.detail.addOauthProfileBrowserSubtitle');
              return (
                <Item
                  key={`add-oauth:${mode}`}
                  testID={`connected-services-action:add-oauth-profile-${mode}`}
                  title={props.oauthAddActionTitle ?? titleKey}
                  subtitle={subtitleKey}
                  icon={<Icon name="plus-circle" size={20} color={theme.colors.accent.blue} />}
                  onPress={() => props.onAddOauthProfile(mode)}
                />
              );
            })
          ) : (
            <Item
              testID="connected-services-action:add-oauth-profile"
              title={props.oauthAddActionTitle ?? t('connectedServices.detail.addOauthProfileTitle')}
              subtitle={t('connectedServices.detail.addOauthProfileSubtitle')}
              icon={<Icon name="plus-circle" size={20} color={theme.colors.accent.blue} />}
              onPress={() => props.onAddOauthProfile(singleOauthMode)}
            />
          )}
        </>
      ) : null}
    </ItemGroup>
  );
});
