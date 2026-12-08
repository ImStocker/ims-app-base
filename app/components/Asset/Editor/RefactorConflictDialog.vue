<template>
  <dialog-content
    class="RefactorConflictDialog"
    @escape-press="choose('cancel')"
  >
    <div class="Form">
      <div class="Dialog-header">
        {{ $t('refactor.dialog.header') }}
      </div>
      <div class="Dialog-message">
        {{ $t('refactor.dialog.message') }}
      </div>
      <div class="RefactorConflictDialog-assets">
        <template v-if="projectInfo">
          <asset-link
            v-for="asset of visibleAssets"
            :key="asset.id"
            :project="projectInfo"
            :asset="asset"
            class="RefactorConflictDialog-assetLink"
            target="_blank"
          ></asset-link>
        </template>
        <span
          v-if="hiddenAssetsCount > 0"
          class="RefactorConflictDialog-more"
          :title="hiddenAssetsTitle"
        >
          +{{ hiddenAssetsCount }}
        </span>
      </div>
      <div class="Form-row-buttons">
        <div class="Form-row-buttons-center use-buttons-action">
          <button type="button" class="is-button" @click="choose('cancel')">
            {{ $t('refactor.dialog.cancel') }}
          </button>
          <button type="button" class="is-button" @click="choose('self')">
            {{ $t('refactor.dialog.applySelf') }}
          </button>
          <button
            ref="input"
            type="button"
            class="is-button accent"
            @click="choose('all')"
          >
            {{ $t('refactor.dialog.applyAll') }}
          </button>
        </div>
      </div>
    </div>
  </dialog-content>
</template>

<script lang="ts" type="text/ecmascript-6">
import { defineComponent, type PropType } from 'vue';
import DialogContent from '../../Dialog/DialogContent.vue';
import AssetLink from '../AssetLink.vue';
import type { DialogInterface } from '../../../logic/managers/DialogManager';
import { RefactorHandlerConflictResult } from '../../../logic/types/RefactorHandler';
import type { AssetFullInstanceR } from '../../../logic/types/AssetFullInstance';
import type { AssetLink as AssetLinkData } from '../../../logic/types/AssetsType';
import type { ProjectFullInfo } from '../../../logic/types/ProjectTypes';
import ProjectManager from '../../../logic/managers/ProjectManager';

const MAX_VISIBLE_ASSETS = 3;

type ConflictAsset = AssetFullInstanceR | AssetLinkData;

type DialogProps = {
  conflictingAssets: ConflictAsset[];
};

type DialogResult = RefactorHandlerConflictResult | Record<string, any>;

export default defineComponent({
  name: 'RefactorConflictDialog',
  components: {
    DialogContent,
    AssetLink,
  },
  props: {
    dialog: {
      type: Object as PropType<DialogInterface<DialogProps, DialogResult>>,
      required: true,
    },
  },
  computed: {
    conflictingAssets(): ConflictAsset[] {
      return this.dialog.state.conflictingAssets;
    },
    projectInfo(): ProjectFullInfo | null {
      return this.$getAppManager().get(ProjectManager).getProjectInfo();
    },
    visibleAssets(): ConflictAsset[] {
      return this.conflictingAssets.slice(0, MAX_VISIBLE_ASSETS);
    },
    hiddenAssetsCount(): number {
      return Math.max(0, this.conflictingAssets.length - MAX_VISIBLE_ASSETS);
    },
    hiddenAssetsTitle(): string {
      return this.conflictingAssets
        .slice(MAX_VISIBLE_ASSETS)
        .map((c) => c.title)
        .join('\n');
    },
  },
  methods: {
    choose(option: 'cancel' | 'self' | 'all') {
      if (option === 'cancel') {
        this.dialog.close(RefactorHandlerConflictResult.CANCEL);
      } else if (option === 'self') {
        this.dialog.close(RefactorHandlerConflictResult.APPLY_SELF);
      } else {
        this.dialog.close({ applyToAll: true });
      }
    },
  },
});
</script>

<style lang="scss" rel="stylesheet/scss" scoped>
@use '$style/Form';

.Dialog-message {
  margin-bottom: 4px;
}

.RefactorConflictDialog-assets {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 8px;
  margin-bottom: 20px;
}

.RefactorConflictDialog-assetLink {
  color: var(--local-link-color);
  text-decoration: none;
}

.RefactorConflictDialog-more {
  color: var(--local-sub-text-color);
  cursor: default;
}
</style>
