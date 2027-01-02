#ifndef VERITAS_CORE_H
#define VERITAS_CORE_H

#include <stddef.h>
#include <stdint.h>

typedef struct {
  uint8_t *data;
  size_t len;
  uint32_t code;
} VkCoreResponse;

uint32_t vk_core_bridge_version(void);
/* The input stays with the caller. Release a successful response exactly once. */
VkCoreResponse vk_core_call_v1(const uint8_t *data, size_t len);
void vk_core_free_v1(uint8_t *data, size_t len);

#endif
