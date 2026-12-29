import React from 'react';

import type {
    ProviderSettingFieldDef,
    ProviderSettingsSectionDef,
} from '@/agents/providers/shared/providerSettingsPlugin';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';

import { ProviderSettingsBooleanField } from './ProviderSettingsBooleanField';
import { ProviderSettingsEnumField, ProviderSettingsMultiEnumField } from './ProviderSettingsEnumField';
import { resolveProviderSettingsText } from './providerSettingsText';

type ProviderSettingsFieldsProps = Readonly<{
    sections: readonly ProviderSettingsSectionDef[];
    readFieldValue: (field: ProviderSettingFieldDef) => unknown;
    setFieldValue: (field: ProviderSettingFieldDef, value: unknown) => void;
    openMenu: string | null;
    setOpenMenu: (key: string | null) => void;
    popoverBoundaryRef: React.RefObject<unknown>;
}>;

const ProviderSettingsSection = React.memo(function ProviderSettingsSection(props: Readonly<{
    section: ProviderSettingsSectionDef;
    readFieldValue: (field: ProviderSettingFieldDef) => unknown;
    setFieldValue: (field: ProviderSettingFieldDef, value: unknown) => void;
    openMenu: string | null;
    setOpenMenu: (key: string | null) => void;
    popoverBoundaryRef: React.RefObject<unknown>;
}>) {
    return (
        <ItemGroup
            title={resolveProviderSettingsText(props.section.title)}
            footer={resolveProviderSettingsText(props.section.footer)}
        >
            {props.section.fields.map((field) => {
                const value = props.readFieldValue(field);

                if (field.kind === 'boolean') {
                    return (
                        <ProviderSettingsBooleanField
                            key={field.key}
                            field={field}
                            value={value}
                            setFieldValue={props.setFieldValue}
                        />
                    );
                }

                if (field.kind === 'multiEnum') {
                    return (
                        <ProviderSettingsMultiEnumField
                            key={field.key}
                            field={field}
                            value={value}
                            open={props.openMenu === field.key}
                            setOpen={(next) => props.setOpenMenu(next ? field.key : null)}
                            popoverBoundaryRef={props.popoverBoundaryRef}
                            setFieldValue={props.setFieldValue}
                        />
                    );
                }

                return (
                    <ProviderSettingsEnumField
                        key={field.key}
                        field={field}
                        value={value}
                        open={props.openMenu === field.key}
                        setOpen={(next) => props.setOpenMenu(next ? field.key : null)}
                        popoverBoundaryRef={props.popoverBoundaryRef}
                        setFieldValue={props.setFieldValue}
                    />
                );
            })}
        </ItemGroup>
    );
});

export const ProviderSettingsFields = React.memo(function ProviderSettingsFields(props: ProviderSettingsFieldsProps) {
    return (
        <>
            {props.sections.map((section) => (
                <ProviderSettingsSection
                    key={section.id}
                    section={section}
                    readFieldValue={props.readFieldValue}
                    setFieldValue={props.setFieldValue}
                    openMenu={props.openMenu}
                    setOpenMenu={props.setOpenMenu}
                    popoverBoundaryRef={props.popoverBoundaryRef}
                />
            ))}
        </>
    );
});
