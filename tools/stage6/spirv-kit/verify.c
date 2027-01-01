// Fixed, checked Runelle Stage-6 Vulkan compute smoke test.
#include <vulkan/vulkan.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "../gpu-layout.h"
#if defined(MATRIX_CASE) || defined(WINDOW_CASE) || defined(RECT_CASE)
#error Row flags must be supplied by the pinned fixture header
#endif
#include "score.h"
#ifndef FLOAT_BITS
#define FLOAT_BITS 0
#endif

#define CHECK(call) do { VkResult rc=(call); if (rc!=VK_SUCCESS) { \
  fprintf(stderr,"%s failed (%d)\n",#call,rc); exit(1); } } while (0)

#ifdef EARLY_CASE
static const int64_t input[][4]={
  {7,0,0,0},{5,10,3,0},{-7,4,5,2},{5,-1,0,0},
  {INT64_MAX,2,2,1},{INT64_MAX,2,1,0},{1,4097,4096,0},
  {1,4097,4097,1},{2,1,0,0},{INT64_MIN,1,2,-1}
};
static const int64_t expected[][2]={
  {7,0},{15,0},{-14,0},{0,2},{0,3},{INT64_MAX,0},{4096,0},
  {0,4},{0,3},{0,3}
};
#elif defined(LOOP_CASE)
static const int64_t input[][4]={
  {10,3,2,4},{-8,3,1,3},{INT64_MAX,1,0,1},{INT64_MIN,1,-1,1},
  {INT64_MAX,2,0,1},{INT64_MIN,1,0,1},{INT64_MAX,1,1,1},
  {1,4096,0,1},{1,4097,0,1},{0,4097,0,0},{1,4096,0,0},
  {INT64_MIN,-1,1,0},{7,0,17,-2},{INT64_MIN,0,4,2}
};
static const int64_t expected[][2]={
  {8,0},{8,0},{INT64_MAX,0},{INT64_MAX,0},
  {0,3},{0,3},{0,3},{4096,0},{0,4},{0,4},{0,3},{0,2},{-8,0},{2,0}
};
#elif !FLOAT_BITS && !defined(TABLE_CASE)
static const int64_t input[][4]={
  {10,3,2,4},{-8,3,1,3},{INT64_MAX,1,0,1},{INT64_MIN,1,0,2},
  {INT64_MAX,2,0,1},{INT64_MIN,2,0,1},{INT64_MAX,1,1,1},
  {INT64_MIN,1,-1,1},{2,3,4,0},{INT64_MIN,1,0,-1},
  {INT64_MIN,-1,1,0},{7,0,17,-2},{INT64_MIN,0,4,2}
};
static const int64_t expected[][2]={
  {8,0},{-7,0},{INT64_MAX,0},{INT64_MIN/2,0},
  {0,3},{0,3},{0,3},{0,3},{0,3},{0,3},{0,2},{-8,0},{2,0}
};
#endif
#if defined(MATRIX_CASE) + defined(WINDOW_CASE) + defined(RECT_CASE) > 1
#error Ambiguous row fixture
#elif defined(MATRIX_CASE) || defined(WINDOW_CASE) || defined(RECT_CASE)
#if (defined(MATRIX_CASE) && MATRIX_CASE != 1) || (defined(WINDOW_CASE) && WINDOW_CASE != 1) || (defined(RECT_CASE) && RECT_CASE != 1)
#error Unknown row fixture
#endif
enum { ENTRY_COLUMNS=14 };
#else
enum { ENTRY_COLUMNS=4 };
#endif
enum { N=sizeof(input)/sizeof(input[0]) };
_Static_assert(sizeof(input[0])==ENTRY_COLUMNS*8,"wrong input stride");
_Static_assert(sizeof(expected[0])==16 && sizeof(expected)/sizeof(expected[0])==N,
               "expected one (value,status) pair per row");

int main(int argc,char **argv) {
  int cpu=argc==2 && !strcmp(argv[1],"--software");
  if (argc!=1 && !cpu) return 2;
  VkInstance instance;
  VkInstanceCreateInfo ci={.sType=VK_STRUCTURE_TYPE_INSTANCE_CREATE_INFO};
  CHECK(vkCreateInstance(&ci,NULL,&instance));
  uint32_t count=32;
  VkPhysicalDevice devices[32],pd=VK_NULL_HANDLE;
  CHECK(vkEnumeratePhysicalDevices(instance,&count,devices));
  uint32_t family=0;
  for (uint32_t i=0;i<count && !pd;i++) {
    VkPhysicalDeviceProperties p;
    VkPhysicalDeviceFeatures f;
    vkGetPhysicalDeviceProperties(devices[i],&p);
    vkGetPhysicalDeviceFeatures(devices[i],&f);
    if (p.limits.maxComputeWorkGroupCount[0] < N+1 ||
        p.limits.maxPerStageDescriptorStorageBuffers < 2) continue;
    if (!f.shaderInt64 || (FLOAT_BITS==64 && !f.shaderFloat64)) continue;
    if (cpu ? p.deviceType!=VK_PHYSICAL_DEVICE_TYPE_CPU :
        (p.deviceType!=VK_PHYSICAL_DEVICE_TYPE_DISCRETE_GPU || p.vendorID!=0x10de ||
         !strstr(p.deviceName,"RTX 5080"))) continue;
    VkQueueFamilyProperties queues[64];
    uint32_t n=64;
    vkGetPhysicalDeviceQueueFamilyProperties(devices[i],&n,queues);
    for (uint32_t j=0;j<n;j++) if (queues[j].queueFlags & VK_QUEUE_COMPUTE_BIT) {
      family=j;
      pd=devices[i];
      printf("%s: %s driver %u\n",cpu?"software":"discrete GPU",p.deviceName,p.driverVersion);
      break;
    }
  }
  if (!pd) { fprintf(stderr,"Required Vulkan compute device with shaderInt64 unavailable or missing requested float capability\n"); return 2; }
  float priority=1;
  VkDeviceQueueCreateInfo qci={.sType=VK_STRUCTURE_TYPE_DEVICE_QUEUE_CREATE_INFO,
    .queueFamilyIndex=family,.queueCount=1,.pQueuePriorities=&priority};
  VkPhysicalDeviceFeatures flags={.shaderInt64=VK_TRUE,.shaderFloat64=(FLOAT_BITS==64)};
  VkDeviceCreateInfo dci={.sType=VK_STRUCTURE_TYPE_DEVICE_CREATE_INFO,
    .queueCreateInfoCount=1,.pQueueCreateInfos=&qci,.pEnabledFeatures=&flags};
  VkDevice d;
  CHECK(vkCreateDevice(pd,&dci,NULL,&d));
  VkQueue q;
  vkGetDeviceQueue(d,family,0,&q);
  VkBuffer buf[2];
  VkDeviceMemory mem[2];
  VkPhysicalDeviceMemoryProperties props;
  vkGetPhysicalDeviceMemoryProperties(pd,&props);
  void *mapped[2], *data[2];
  VkPhysicalDeviceProperties deviceProps;
  vkGetPhysicalDeviceProperties(pd,&deviceProps);
  enum { PREFIX_ROWS=16 };
  VkDescriptorSetLayoutBinding bindings[2];
  R6GpuBinding views[2];
  VkDescriptorBufferInfo infos[2];
  for (uint32_t i=0;i<2;i++) {
    VkDeviceSize stride=i?sizeof(expected[0]):sizeof(input[0]);
    VkDeviceSize size=(PREFIX_ROWS+N+i)*stride;
    VkBufferCreateInfo bc={.sType=VK_STRUCTURE_TYPE_BUFFER_CREATE_INFO,
      .size=size,.usage=VK_BUFFER_USAGE_STORAGE_BUFFER_BIT};
    CHECK(vkCreateBuffer(d,&bc,NULL,&buf[i]));
    VkMemoryRequirements req;
    vkGetBufferMemoryRequirements(d,buf[i],&req);
    uint32_t t=0;
    VkMemoryPropertyFlags want=VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT|VK_MEMORY_PROPERTY_HOST_COHERENT_BIT;
    for (;t<props.memoryTypeCount;t++) if ((req.memoryTypeBits&(1u<<t)) &&
        (props.memoryTypes[t].propertyFlags&want)==want) break;
    if (t==props.memoryTypeCount) { fprintf(stderr,"No coherent mapped storage\n"); return 2; }
    VkMemoryAllocateInfo alloc={.sType=VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO,
      .allocationSize=req.size,.memoryTypeIndex=t};
    CHECK(vkAllocateMemory(d,&alloc,NULL,&mem[i]));
    CHECK(vkBindBufferMemory(d,buf[i],mem[i],0));
    R6GpuBinding parent={(uint64_t)(uintptr_t)mem[i],req.size,0,size};
    if (!r6_gpu_slice(parent,PREFIX_ROWS,N+i,stride,
                      deviceProps.limits.minStorageBufferOffsetAlignment,&views[i]) ||
        views[i].binding_bytes>deviceProps.limits.maxStorageBufferRange) return 2;
    CHECK(vkMapMemory(d,mem[i],0,size,0,&mapped[i]));
    memset(mapped[i],0xa5,size);
    data[i]=(unsigned char *)mapped[i]+views[i].offset_bytes;
    bindings[i]=(VkDescriptorSetLayoutBinding){i,VK_DESCRIPTOR_TYPE_STORAGE_BUFFER,1,VK_SHADER_STAGE_COMPUTE_BIT,NULL};
    infos[i]=(VkDescriptorBufferInfo){buf[i],views[i].offset_bytes,views[i].binding_bytes};
  }
  // The shader derives the active count from the input descriptor.
  R6GpuTensor tensor={N,sizeof(input[0])/sizeof(input[0][0]),views[0],views[1]};
  if (!r6_gpu_tensor_ok(tensor,R6_VULKAN,ENTRY_COLUMNS,N+1)) {
    fprintf(stderr,"Invalid Vulkan row shape or aliased allocation\n");
    return 2;
  }
  memcpy(data[0],input,sizeof(input));
  VkDescriptorSetLayout layout;
  VkDescriptorSetLayoutCreateInfo lc={.sType=VK_STRUCTURE_TYPE_DESCRIPTOR_SET_LAYOUT_CREATE_INFO,
    .bindingCount=2,.pBindings=bindings};
  CHECK(vkCreateDescriptorSetLayout(d,&lc,NULL,&layout));
  VkDescriptorPool pool;
  VkDescriptorPoolSize size={VK_DESCRIPTOR_TYPE_STORAGE_BUFFER,2};
  VkDescriptorPoolCreateInfo pc={.sType=VK_STRUCTURE_TYPE_DESCRIPTOR_POOL_CREATE_INFO,
    .maxSets=1,.poolSizeCount=1,.pPoolSizes=&size};
  CHECK(vkCreateDescriptorPool(d,&pc,NULL,&pool));
  VkDescriptorSet set;
  VkDescriptorSetAllocateInfo da={.sType=VK_STRUCTURE_TYPE_DESCRIPTOR_SET_ALLOCATE_INFO,
    .descriptorPool=pool,.descriptorSetCount=1,.pSetLayouts=&layout};
  CHECK(vkAllocateDescriptorSets(d,&da,&set));
  for (uint32_t i=0;i<2;i++) {
    VkWriteDescriptorSet w={.sType=VK_STRUCTURE_TYPE_WRITE_DESCRIPTOR_SET,.dstSet=set,
      .dstBinding=i,.descriptorCount=1,.descriptorType=VK_DESCRIPTOR_TYPE_STORAGE_BUFFER,.pBufferInfo=&infos[i]};
    vkUpdateDescriptorSets(d,1,&w,0,NULL);
  }
  VkPipelineLayout pl;
  VkPipelineLayoutCreateInfo plc={.sType=VK_STRUCTURE_TYPE_PIPELINE_LAYOUT_CREATE_INFO,
    .setLayoutCount=1,.pSetLayouts=&layout};
  CHECK(vkCreatePipelineLayout(d,&plc,NULL,&pl));
  VkShaderModule shader;
  VkShaderModuleCreateInfo sc={.sType=VK_STRUCTURE_TYPE_SHADER_MODULE_CREATE_INFO,
    .codeSize=sizeof(code),.pCode=code};
  CHECK(vkCreateShaderModule(d,&sc,NULL,&shader));
  VkPipeline pipeline;
  VkComputePipelineCreateInfo cc={.sType=VK_STRUCTURE_TYPE_COMPUTE_PIPELINE_CREATE_INFO,
    .layout=pl,.stage={.sType=VK_STRUCTURE_TYPE_PIPELINE_SHADER_STAGE_CREATE_INFO,
    .stage=VK_SHADER_STAGE_COMPUTE_BIT,.module=shader,.pName="main"}};
  CHECK(vkCreateComputePipelines(d,VK_NULL_HANDLE,1,&cc,NULL,&pipeline));
  VkCommandPool cp;
  VkCommandPoolCreateInfo cpc={.sType=VK_STRUCTURE_TYPE_COMMAND_POOL_CREATE_INFO,.queueFamilyIndex=family};
  CHECK(vkCreateCommandPool(d,&cpc,NULL,&cp));
  VkCommandBuffer cmd;
  VkCommandBufferAllocateInfo ca={.sType=VK_STRUCTURE_TYPE_COMMAND_BUFFER_ALLOCATE_INFO,
    .commandPool=cp,.commandBufferCount=1};
  CHECK(vkAllocateCommandBuffers(d,&ca,&cmd));
  VkCommandBufferBeginInfo begin={.sType=VK_STRUCTURE_TYPE_COMMAND_BUFFER_BEGIN_INFO};
  CHECK(vkBeginCommandBuffer(cmd,&begin));
  vkCmdBindPipeline(cmd,VK_PIPELINE_BIND_POINT_COMPUTE,pipeline);
  vkCmdBindDescriptorSets(cmd,VK_PIPELINE_BIND_POINT_COMPUTE,pl,0,1,&set,0,NULL);
  vkCmdDispatch(cmd,N+1,1,1);
  VkMemoryBarrier barrier={.sType=VK_STRUCTURE_TYPE_MEMORY_BARRIER,
    .srcAccessMask=VK_ACCESS_SHADER_WRITE_BIT,.dstAccessMask=VK_ACCESS_HOST_READ_BIT};
  vkCmdPipelineBarrier(cmd,VK_PIPELINE_STAGE_COMPUTE_SHADER_BIT,VK_PIPELINE_STAGE_HOST_BIT,0,
    1,&barrier,0,NULL,0,NULL);
  CHECK(vkEndCommandBuffer(cmd));
  VkSubmitInfo si={.sType=VK_STRUCTURE_TYPE_SUBMIT_INFO,.commandBufferCount=1,.pCommandBuffers=&cmd};
  CHECK(vkQueueSubmit(q,1,&si,VK_NULL_HANDLE));
  CHECK(vkQueueWaitIdle(q));
  unsigned char sentinel[16];
  memset(sentinel,0xa5,sizeof(sentinel));
  int bad=memcmp(data[0],input,sizeof(input)) || memcmp(data[1],expected,sizeof(expected)) ||
      memcmp((unsigned char *)data[1]+sizeof(expected),sentinel,sizeof(sentinel));
  for (int i=0;i<2;i++) for (size_t j=0;j<views[i].offset_bytes;j++)
    if (((unsigned char *)mapped[i])[j]!=0xa5) bad=1;
  for (int i=0;i<N && bad;i++) if (memcmp((unsigned char *)data[1]+16*i,expected[i],16))
    fprintf(stderr,"row %d failed\n",i);
  vkDestroyCommandPool(d,cp,NULL);
  vkDestroyPipeline(d,pipeline,NULL);
  vkDestroyShaderModule(d,shader,NULL);
  vkDestroyPipelineLayout(d,pl,NULL);
  vkDestroyDescriptorPool(d,pool,NULL);
  vkDestroyDescriptorSetLayout(d,layout,NULL);
  for (int i=0;i<2;i++) {
    vkUnmapMemory(d,mem[i]);
    vkDestroyBuffer(d,buf[i],NULL);
    vkFreeMemory(d,mem[i],NULL);
  }
  vkDestroyDevice(d,NULL);
  vkDestroyInstance(instance,NULL);
  if (bad) return 1;
  printf("%d exact rows and sentinel passed\n",N);
  return 0;
}
