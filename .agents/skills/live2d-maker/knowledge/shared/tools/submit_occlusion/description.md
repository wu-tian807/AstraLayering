全部终止部件及其多深度区域检查完成后，提交当前候选。无需再次传入深度表。成功返回 completed 和部件数 parts，流程据此保存 occlusion.json v3。若提示缺项，用 check_occlusion_part 补齐列出的部件后再提交。
