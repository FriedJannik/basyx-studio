<template>
  <v-dialog v-model="open" max-width="480">
    <template #activator="{ props: activator }">
      <v-btn
        v-bind="activator"
        data-test="app-builder-data-access"
        :prepend-icon="visibleTarget ? 'mdi-database-eye-outline' : 'mdi-database-lock-outline'"
        :text="label"
      />
    </template>

    <v-card max-height="85vh" :title="t('data.title')">
      <v-card-text class="overflow-y-auto">
        <p class="mb-4">{{ t('data.details', { agent: agentName }) }}</p>

        <v-progress-linear v-if="targets.isLoading.value" />

        <v-radio-group
          v-model="chosenTarget"
          data-test="app-builder-data-target"
          :disabled="busy || saving"
          hide-details
          :label="t('data.infrastructure')"
        >
          <v-radio v-for="target in infrastructures" :key="target.id" :label="target.name" :value="target.id" />
        </v-radio-group>

        <ProblemAlert v-if="error || targets.error.value" :error="error || targets.error.value" />
      </v-card-text>

      <v-card-actions>
        <v-btn
          data-test="app-builder-data-revoke"
          :disabled="saving"
          :text="t('data.revoke')"
          @click="change(null)"
        />

        <v-spacer />

        <v-btn
          data-test="app-builder-data-request"
          :disabled="busy || saving || !chosenTarget"
          :text="t('data.request')"
          @click="forRequest"
        />

        <v-btn
          data-test="app-builder-data-chat"
          :disabled="busy || saving || !chosenTarget"
          :text="t('data.chat')"
          @click="change(chosenTarget)"
        />
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>

<script lang="ts" setup>
  import type { Target } from '#shared/contract'
  import { useQuery } from '@pinia/colada'
  import { computed, ref, shallowRef, watch } from 'vue'
  import { useI18n } from './i18n'

  const props = defineProps<{
    agentName: string
    busy: boolean
    conversationId: string
    requestTargetId?: string | null
  }>()
  const emit = defineEmits<{ request: [targetId: string | null | undefined] }>()
  const { t } = useI18n()
  const client = useAppBuilderClient()
  const api = useStudioApi()
  const open = ref(false)
  const saving = ref(false)
  const error = shallowRef<unknown>(null)
  const chosenTarget = ref<string | null>(null)
  const chatTarget = ref<string | null>(null)
  const activeTarget = ref<string | null>(null)
  const targets = useQuery({ key: ['targets'], query: ({ signal }) => api<{ items: Target[] }>('/targets', { signal }) })
  const infrastructures = computed(() => targets.data.value?.items.filter(target => target.kind === 'live') ?? [])
  const visibleTarget = computed(() => props.busy ? activeTarget.value : (props.requestTargetId === undefined ? chatTarget.value : props.requestTargetId))
  const label = computed(() => {
    const target = infrastructures.value.find(item => item.id === visibleTarget.value)
    return visibleTarget.value
      ? t(!props.busy && props.requestTargetId ? 'data.requestLabel' : 'data.grantedLabel', { target: target?.name ?? visibleTarget.value })
      : t('data.deniedLabel')
  })

  let revision = 0
  async function load () {
    const request = ++revision
    try {
      const current = await client.call('getDataAccess', { conversationId: props.conversationId })
      if (request === revision) {
        chatTarget.value = current.targetId
        activeTarget.value = current.activeTargetId
      }
    } catch (error_) {
      if (request === revision) {
        error.value = error_
      }
    }
  }

  watch(() => props.busy, load, { immediate: true })
  watch(open, shown => {
    if (shown) {
      chosenTarget.value = visibleTarget.value
      void load()
    }
  })

  function forRequest () {
    if (chosenTarget.value && !props.busy) {
      emit('request', chosenTarget.value)
      open.value = false
    }
  }

  async function change (targetId: string | null) {
    saving.value = true
    error.value = null
    ++revision
    try {
      const result = await client.call('setDataAccess', { conversationId: props.conversationId, targetId })
      chatTarget.value = result.targetId
      activeTarget.value = null
      emit('request', undefined)
      open.value = false
    } catch (error_) {
      error.value = error_
    } finally {
      saving.value = false
    }
  }
</script>
