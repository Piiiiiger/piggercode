import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';

import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { useRouter } from 'expo-router';
import Constants from 'expo-constants';
import * as Application from 'expo-application';
import { useSocketStatus } from '@/sync/domains/state/storage';
import { Modal } from '@/modal';
import { getServerUrl, setServerUrl, validateServerUrl } from '@/sync/domains/server/serverConfig';
import { useUnistyles } from 'react-native-unistyles';
import { MotionPreviewDevSection } from '@/components/devSettings/MotionPreviewDevSection';
import { WebHmrDevSettingsSection } from '@/components/devSettings/WebHmrDevSettingsSection';
import { Icon } from '@/components/ui/icons/Icon';

export default function DevScreen() {
    const router = useRouter();
    const socketStatus = useSocketStatus();
    const { theme } = useUnistyles();

    const handleEditServerUrl = async () => {
        const currentUrl = getServerUrl();

        const newUrl = await Modal.prompt(
            'Edit API Endpoint',
            'Enter the server URL:',
            {
                defaultValue: currentUrl,
                confirmText: 'Save'
            }
        );

        if (newUrl && newUrl !== currentUrl) {
            const validation = validateServerUrl(newUrl);
            if (validation.valid) {
                setServerUrl(newUrl);
                Modal.alert('Success', 'Server URL updated. Please restart the app for changes to take effect.');
            } else {
                Modal.alert('Invalid URL', validation.error || 'Please enter a valid URL');
            }
        }
    };

    // Helper function to format time ago
    const formatTimeAgo = (timestamp: number | null): string => {
        if (!timestamp) return '';

        const now = Date.now();
        const diff = now - timestamp;
        const seconds = Math.floor(diff / 1000);
        const minutes = Math.floor(seconds / 60);
        const hours = Math.floor(minutes / 60);
        const days = Math.floor(hours / 24);

        if (seconds < 10) return 'Just now';
        if (seconds < 60) return `${seconds}s ago`;
        if (minutes < 60) return `${minutes}m ago`;
        if (hours < 24) return `${hours}h ago`;
        if (days < 7) return `${days}d ago`;

        return new Date(timestamp).toLocaleDateString();
    };

    // Helper function to get socket status subtitle
    const getSocketStatusSubtitle = (): string => {
        const { status, lastConnectedAt, lastDisconnectedAt } = socketStatus;

        if (status === 'connected' && lastConnectedAt) {
            return `Connected ${formatTimeAgo(lastConnectedAt)}`;
        } else if ((status === 'disconnected' || status === 'error') && lastDisconnectedAt) {
            return `Last connected ${formatTimeAgo(lastDisconnectedAt)}`;
        } else if (status === 'connecting') {
            return 'Connecting to server...';
        }

        return 'No connection info';
    };

    // Socket status indicator component
    const SocketStatusIndicator = () => {
        switch (socketStatus.status) {
            case 'connected':
                return <Icon name="check-circle" size={20} color="#34C759" />;
            case 'connecting':
                return <ActivitySpinner size="small" color={theme.colors.text.secondary} />;
            case 'error':
                return <Icon name="x-circle" size={20} color="#FF3B30" />;
            case 'disconnected':
                return <Icon name="x-circle" size={20} color="#FF9500" />;
            default:
                return <Icon name="question" size={20} color="#8E8E93" />;
        }
    };

    return (
        <ItemList>
            <WebHmrDevSettingsSection />

            {/* App Information */}
            <ItemGroup title="App Information">
                <Item
                    title="Version"
                    detail={Constants.expoConfig?.version || '1.0.0'}
                />
                <Item
                    title="Build Number"
                    detail={Application.nativeBuildVersion || 'N/A'}
                />
                <Item
                    title="SDK Version"
                    detail={Constants.expoConfig?.sdkVersion || 'Unknown'}
                />
                <Item
                    title="Platform"
                    detail={`${Constants.platform?.ios ? 'iOS' : 'Android'} ${Constants.systemVersion || ''}`}
                />
            </ItemGroup>

            {/* Debug Options */}
            <ItemGroup title="Debug Options">
                <Item
                    title="View Logs"
                    icon={<Icon name="file-text" size={29} color="#007AFF" />}
                    onPress={() => router.push('/dev/logs')}
                />
            </ItemGroup>

            {/* Component Demos */}
            <ItemGroup title="Component Demos">
                <Item
                    title="Device Info"
                    subtitle="Safe area insets and device parameters"
                    icon={<Icon name="device-mobile" size={29} color="#007AFF" />}
                    onPress={() => router.push('/dev/device-info')}
                />
                <Item
                    title="List Components"
                    subtitle="Demo of Item, ItemGroup, and ItemList"
                    icon={<Icon name="list" size={29} color="#007AFF" />}
                    onPress={() => router.push('/dev/list-demo')}
                />
                <Item
                    title="Typography"
                    subtitle="All typography styles"
                    icon={<Icon name="text-aa" size={29} color="#007AFF" />}
                    onPress={() => router.push('/dev/typography')}
                />
                <Item
                    title="Colors"
                    subtitle="Color palette and themes"
                    icon={<Icon name="palette" size={29} color="#007AFF" />}
                    onPress={() => router.push('/dev/colors')}
                />
                <Item
                    title="Inverted List Test"
                    subtitle="Test inverted FlatList with keyboard"
                    icon={<Icon name="arrows-down-up" size={29} color="#007AFF" />}
                    onPress={() => router.push('/dev/inverted-list')}
                />
                <Item
                    title="Shimmer View"
                    subtitle="Shimmer loading effects with masks"
                    icon={<Icon name="sparkle" size={29} color="#007AFF" />}
                    onPress={() => router.push('/dev/shimmer-demo')}
                />
                <Item
                    title="Multi Text Input"
                    subtitle="Auto-growing multiline text input"
                    icon={<Icon name="pencil-simple" size={29} color="#007AFF" />}
                    onPress={() => router.push('/dev/multi-text-input')}
                />
                <Item
                    title="Input Styles"
                    subtitle="10+ different input field style variants"
                    icon={<Icon name="palette" size={29} color="#007AFF" />}
                    onPress={() => router.push('/dev/input-styles')}
                />
                <Item
                    title="Modal System"
                    subtitle="Alert, confirm, and custom modals"
                    icon={<Icon name="stack" size={29} color="#007AFF" />}
                    onPress={() => router.push('/dev/modal-demo')}
                />
                <Item
                    title="Unit Tests"
                    subtitle="Run tests in the app environment"
                    icon={<Icon name="flask" size={29} color="#34C759" />}
                    onPress={() => router.push('/dev/tests')}
                />
                <Item
                    title="Unistyles Demo"
                    subtitle="React Native Unistyles features and capabilities"
                    icon={<Icon name="paint-brush" size={29} color="#FF6B6B" />}
                    onPress={() => router.push('/dev/unistyles-demo')}
                />
                <Item
                    title="QR Code Test"
                    subtitle="Test QR code generation with different parameters"
                    icon={<Icon name="qr-code" size={29} color="#007AFF" />}
                    onPress={() => router.push('/dev/qr-test')}
                />
            </ItemGroup>

            <MotionPreviewDevSection />

            {/* Test Features */}
            <ItemGroup title="Test Features" footer="These actions may affect app stability">
                <Item
                    title="Claude OAuth Test"
                    subtitle="Test Claude authentication flow"
                    icon={<Icon name="key" size={29} color="#007AFF" />}
                    onPress={() => router.push('/settings/connect/claude')}
                />
                <Item
                    title="Test Crash"
                    subtitle="Trigger a test crash"
                    destructive={true}
                    icon={<Icon name="warning" size={29} color="#FF3B30" />}
                    onPress={async () => {
                        const confirmed = await Modal.confirm(
                            'Test Crash',
                            'This will crash the app. Continue?',
                            { confirmText: 'Crash', destructive: true }
                        );
                        if (confirmed) {
                            throw new Error('Test crash triggered from dev menu');
                        }
                    }}
                />
            </ItemGroup>

            {/* System */}
            <ItemGroup title="System">
                <Item
                    title="Expo Constants"
                    subtitle="View expoConfig, manifests, and system constants"
                    icon={<Icon name="info" size={29} color="#007AFF" />}
                    onPress={() => router.push('/dev/expo-constants')}
                />
            </ItemGroup>

            {/* Network */}
            <ItemGroup title="Network">
                <Item
                    title="API Endpoint"
                    detail={getServerUrl()}
                    onPress={handleEditServerUrl}
                    detailStyle={{ flex: 1, textAlign: 'right', minWidth: '70%' }}
                />
                <Item
                    title="Socket.IO Status"
                    subtitle={getSocketStatusSubtitle()}
                    detail={socketStatus.status}
                    rightElement={<SocketStatusIndicator />}
                    showChevron={false}
                />
            </ItemGroup>
        </ItemList>
    );
}
