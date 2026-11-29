<template>
  <div
    class="container"
    :class="{ fullscreen, hasMessage: message }"
  >
    <div class="spinner">
      <div class="double-bounce1" />
      <div class="double-bounce2" />
    </div>
    <p
      v-if="message"
      class="loadingMessage"
      role="status"
    >
      {{ message }}
    </p>
  </div>
</template>

<script setup>
defineProps({
  fullscreen: {
    type: Boolean,
    default: false
  },
  message: {
    type: String,
    default: ''
  }
})
</script>

<style scoped src="./FtLoader.css" />
