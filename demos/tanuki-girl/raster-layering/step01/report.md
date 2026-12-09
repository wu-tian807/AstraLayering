# 人物分层绘制报告

现行工程已处理第一轮 22 项及第二轮 14 项反馈。画布为 2752 × 4096，78 个逻辑部件、88 个普通绘画层、1 个口内组、7 张原生透明度蒙版。

[本轮重新打开校验](repair-evidence/repair-02/reopen-check.json) · [本轮默认整图对照](repair-evidence/repair-02/assembled.png)

## 第二轮修画与结构核对

按原部件深度修复腰部断行与各关节搭接。胸片和底衣分别归 35 与 34。19 耳毛通过单件三色控制图重新生成并配准，其他修补采用本件底画及 Krita 原生画笔或橡皮。左耳罩后方额外补齐 14 后发的一处自身缺口。原有逻辑分组、画层 UUID 和深度表逐项核对。

原断带内 366 × 8 像素的 alpha 为 255，原断行及邻行之间无透明断口。七张开口蒙版再次完成开关检查。[腰部像素检查](repair-evidence/repair-02/geometry_acceptance.json) · [后发补绘](repair-evidence/repair-02/earcup-backhair.png)

## 实际层序、归属与修订依据

深度表为 `part-layering/occlusion.json`。表格按实际 KRA 由后到前排列。KRA 路径为 `raster-layering/step01/character-depth.kra`。

耳机连接带按颈缘与耳罩交点重分原有前后片。躯干继续采用肩帽 24.75、下腹帽 32.5 与胸廓及可见腰腹 34。胸片 35 独立承担胸前起伏和布褶。两处结构修订对应下表的现行区域。原有 9 个多深度部件及共同运动关系保留。

| 原 part ID | 实际图层 | UUID | 深度 | 区域与层级依据 |
| --- | --- | --- | ---: | --- |
| `tail` | `tail · 0` | `{dd8f6539-5006-48c6-97bb-ae4e8d11446f}` | 0 | 完整尾巴位于骨盆及双腿后，尾根由前景自然遮挡。 |
| `legs/leg_left/thigh_band_back` | `legs/leg_left/thigh_band_back · 10` | `{880bc808-06fc-4f36-8043-e1a3ab081b97}` | 10 | 完整后带位于左腿和前带后，两端纳入腿与前带的实体覆盖。 |
| `legs/leg_right/anklet_back` | `legs/leg_right/anklet_back · 11` | `{9a57ca32-8645-4993-84f5-e02d0fd00e73}` | 11 | 两条完整后踝环位于右腿及前踝饰后，通过普通绘画层序保留腕侧回转，不附可见部件蒙版。 |
| `head_accessories/tanuki_ornament/tanuki_body` | `head_accessories/tanuki_ornament/tanuki_body · 12` | `{f5c17905-d225-4ba3-9e23-87b727c954bb}` | 12 | 完整后主体、叶片、小耳、尾形与隐藏下颌搭接，位于角色头发及兽耳后；中央下颌前片的上接边界提前到 y386，避免后发根描边穿过分片交界。 |
| `hair/braid_right` | `hair/braid_right · 13` | `{3ee193d9-1641-4c10-83e1-305021e5bc25}` | 13 | 完整后根至原图 y1160–1172 的曲面接合区，位于短后发、脸和颈后。 |
| `headphones/headband` | `headphones/headband · 13.5` | `{3b023157-7854-453a-a6f8-3478d076e144}` | 13.5 | 完整后U形带体和深色端部基座，包含原两端露出的平顶断面，位于辫根13前、后发14及颈22后。端部延续至短接头背面。 |
| `hair/back_hair` | `hair/back_hair · 14` | `{34b6578a-0af6-450d-8698-bb475a8d0b69}` | 14 | 短后发在脸、颈、兽耳、躯干和前发后，覆盖辫根13与耳机后U带13.5；红色内面和原发梢保留。 |
| `face/ears/ear_left/ear_interior` | `face/ears/ear_left/ear_interior · 16` | `{177c6a21-78ac-482c-b7f4-e335f39135ac}` | 16 | 完整左耳内面在左耳毛及耳壳后、后发前；耳壳与侧发自然遮挡，不附透明度蒙版。 |
| `face/ears/ear_right/ear_interior` | `face/ears/ear_right/ear_interior · 17` | `{d86d09b4-95f6-4a1c-b72a-7a3f4a296c5b}` | 17 | 完整右耳内面在右耳毛及耳壳后、后发前；耳壳与侧发自然遮挡，不附透明度蒙版。 |
| `face/ears/ear_left/ear_fur` | `face/ears/ear_left/ear_fur · 18` | `{0d2196e8-b8d1-49d4-ad3c-9ffe473f34f2}` | 18 | 完整左耳毛在内面前、耳壳后，毛根受左侧发遮挡；不附透明度蒙版。 |
| `face/ears/ear_right/ear_fur` | `face/ears/ear_right/ear_fur · 19` | `{cc4c2443-26db-453d-a439-764a076a3824}` | 19 | 完整右耳毛在内面前、耳壳后，毛根受右侧发遮挡；不附透明度蒙版。 |
| `face/ears/ear_left/ear_shell` | `face/ears/ear_left/ear_shell · 20` | `{60d20139-3298-4fd7-b613-9919fbee343c}` | 20 | 完整左耳缘及耳根在内面和耳毛前，前发及左狸爪后；保留真实耳内开口。 |
| `face/ears/ear_right/ear_shell` | `face/ears/ear_right/ear_shell · 21` | `{d5070b8b-c705-4fd1-845b-e79581560c8c}` | 21 | 完整右耳缘在内面和耳毛前、右侧发、发铃和狸爪后；补全回环仍归本件。 |
| `neck` | `neck · 22` | `{e4b2b59e-e6d7-47f3-8e0c-4e2d7223cae8}` | 22 | 完整颈部在后发、后U带13.5前，在颈侧接头22.25、脸、躯干和双耳罩后；顶部圆帽伸入下颌后，底部伸入锁骨承接区。 |
| `headphones/headband` | `headphones/headband · 22.25` | `{00afa5d3-a271-4e4f-8a5d-612e5dfacb4b}` | 22.25 | 仅两侧沿颈缘的浅灰短接头，画面左约 x1329–1356、y1096–1139，右约 x1477–1500、y1084–1129。位于颈22前及耳罩58/59后。 |
| `pelvis` | `pelvis · 22.5` | `{790ef867-928c-4a99-b399-15df4274dbe6}` | 22.5 | 完整两侧髋部肤色普通后片，在尾巴前、双腿后，材料分界位于本件白色短裤裤口线后。 |
| `legs/leg_left/leg` | `legs/leg_left/leg · 23` | `{d1053d43-ca30-44e3-b12c-dd57bfaa8611}` | 23 | 完整左腿、长袜及足趾在尾巴、后腿带及骨盆22.5髋肤前，在骨盆33短裤及前腿带后；圆腿根由短裤遮挡。 |
| `legs/leg_right/leg` | `legs/leg_right/leg · 24` | `{86f44b23-97d8-4db9-a49a-571a81e2cdef}` | 24 | 完整右腿和裸足在尾巴、后踝环、骨盆22.5髋肤前，在骨盆33短裤及前踝饰后；圆腿根伸入短裤后。 |
| `body/torso` | `body/torso · 24.75` | `{63718e0d-e80d-4d04-9699-8e0458f9aa34}` | 24.75 | 画面右侧肩安装圆帽沿肩根扩展为连续底面，位于上臂25后。与34同属躯干，活动时共同运动。 |
| `arms/arm_left/upper_arm` | `arms/arm_left/upper_arm · 25` | `{90f27254-4381-4e79-8c60-de5732c88636}` | 25 | 完整左肩根覆盖躯干肩帽后片24.75，在躯干可见上片34和耳罩后，肘端伸入左前臂后。 |
| `arms/arm_right/upper_arm` | `arms/arm_right/upper_arm · 26` | `{4d60e500-c388-4618-82a2-40ff17d3966a}` | 26 | 完整右上臂在躯干、胸部、前辫57和右耳罩后；肘端由右前臂覆盖。 |
| `arms/arm_left/bracelet_green_back` | `arms/arm_left/bracelet_green_back · 27` | `{ac238898-46b8-4d4f-a1cf-6f1b21383823}` | 27 | 完整浅绿后环在左前臂、掌和绿前环后，由普通层序保持夹腕关系，不使用可见部件蒙版。 |
| `arms/arm_left/bracelet_pink_back` | `arms/arm_left/bracelet_pink_back · 28` | `{8f5385e0-b805-4533-8255-1fcda635c182}` | 28 | 完整粉后环在左前臂、掌、粉前环和铃后；hiddenInReference为false，以普通层序遮挡。 |
| `arms/arm_right/bracelet_cream_back` | `arms/arm_right/bracelet_cream_back · 29` | `{26588c18-e9a8-4fce-b31d-c53c016f298e}` | 29 | 完整米色后环在右前臂、掌及米色前环后；普通层序保留腕侧回转，不挂蒙版。 |
| `arms/arm_right/bracelet_pink_back` | `arms/arm_right/bracelet_pink_back · 30` | `{a6e546af-7fb6-4a1f-aca3-905770d907a4}` | 30 | 完整粉后环在右前臂、掌、粉前环及米色前环后；普通层序保留原图回转。 |
| `arms/arm_left/forearm` | `arms/arm_left/forearm · 31` | `{29fa7918-9518-4a4a-b379-0f08edcf01e0}` | 31 | 完整左前臂覆盖上臂肘端，腕端在左掌后；两后腕环前、两前腕环后。 |
| `arms/arm_right/forearm` | `arms/arm_right/forearm · 32` | `{ef4e27bf-0f14-4491-bb7b-d38d06649d5a}` | 32 | 完整右前臂覆盖上臂肘端，腕端在右掌后；后腕环在后，前腕环和前辫57在前。 |
| `body/torso` | `body/torso · 32.5` | `{8b1f89f0-2c3f-4421-9355-4f2a1ba3affe}` | 32.5 | 沿裤腰两侧圆接、向画布 y1996 附近收圆的完整下腹帽。上缘从约 y1833 起与34实心搭接，位于骨盆短裤33后。 |
| `legs/leg_left/thigh_band_front` | `legs/leg_left/thigh_band_front · 32.75` | `{9e5f247b-9444-446c-8530-dbbd6c5d1c2a}` | 32.75 | 完整左腿前带位于左腿23之前、骨盆短裤33之后。前带下段和长袜外露，上端在短裤内保留搭接。前后带仍共同夹住左腿。 |
| `pelvis` | `pelvis · 33` | `{156c6b41-b9c6-4907-b5c2-bb3a2a93c794}` | 33 | 完整白色短裤前片、裤口描线及上接帽盖，在双腿前、躯干下腹圆帽32.5前、躯干可见上片34后；原生修画接色，不挂接合蒙版。 |
| `body/torso` | `body/torso · 34` | `{c13baa1e-e1c3-4972-9fc2-5cbacec2b132}` | 34 | 锁骨、肩胸承接底、平口衣面及裤腰曲线以上的可见腹部。画面左肩在前辫后与上臂26实心搭接，另一肩与24.75相接。以平顺胸廓作为胸片35的底体，连续下带保留在本片。 |
| `body/breast` | `body/breast · 35` | `{c8560120-cdf8-4300-925e-80a659cb5039}` | 35 | 完整胸部在躯干前、前辫57和双耳罩后。胸前起伏与随动布褶归本件，躯干34提供连续胸廓及独立下带。 |
| `arms/arm_left/hand/little_finger` | `arms/arm_left/hand/little_finger · 36` | `{b872d588-47b1-4e1a-a979-54b77a51f5cc}` | 36 | 完整左小指在同手无名指、中指、食指和掌后，默认由叠指与掌的实体遮挡。 |
| `arms/arm_right/hand/little_finger` | `arms/arm_right/hand/little_finger · 37` | `{2d9d6144-815a-48be-a4d1-71d93984643c}` | 37 | 完整右小指在同手无名指、中指、食指和掌后，默认由叠指与掌的实体遮挡。 |
| `arms/arm_left/hand/ring_finger` | `arms/arm_left/hand/ring_finger · 38` | `{6e0ec824-3ad8-4ff8-af5e-68253408928c}` | 38 | 完整左无名指在小指前、中指、食指和掌后；默认短指端和下缘自然露出。 |
| `arms/arm_right/hand/ring_finger` | `arms/arm_right/hand/ring_finger · 39` | `{c65a4a3b-6186-41c0-9f52-4de88c24768d}` | 39 | 完整右无名指在小指前、中指、食指和掌后；默认短圆端自然露出。 |
| `arms/arm_left/hand/middle_finger` | `arms/arm_left/hand/middle_finger · 40` | `{12083a51-7845-4bd5-af72-95a21fd95c99}` | 40 | 完整左中指在无名指前、食指和掌后，保留指腹和完整根部。 |
| `arms/arm_right/hand/middle_finger` | `arms/arm_right/hand/middle_finger · 41` | `{66c47adb-223c-4c75-a13b-59961eb3e0bc}` | 41 | 完整右中指在无名指前、食指和掌后。 |
| `arms/arm_left/hand/thumb` | `arms/arm_left/hand/thumb · 42` | `{ca55c62d-dd9d-44e6-868e-eede759cba08}` | 42 | 完整左拇指在掌和食指后，根部伸入掌下。 |
| `arms/arm_right/hand/thumb` | `arms/arm_right/hand/thumb · 43` | `{c4c1770a-939b-4e55-a63e-e9ff67a1aed2}` | 43 | 完整右拇指在掌和食指后，根部伸入掌下。 |
| `arms/arm_left/hand/index_finger` | `arms/arm_left/hand/index_finger · 44` | `{27374120-a481-4829-b1d3-ecd540234de0}` | 44 | 完整左食指在中指、无名指及拇指前，掌后，完整根部保留。 |
| `arms/arm_right/hand/index_finger` | `arms/arm_right/hand/index_finger · 45` | `{72e8a9e6-f8cb-4a88-87ce-1a6aaa03d757}` | 45 | 完整右食指在中指、无名指及拇指前，掌后。 |
| `arms/arm_left/hand/palm` | `arms/arm_left/hand/palm · 46` | `{76f05619-6524-4f0c-8b22-d8fcda5441cc}` | 46 | 完整左掌在指根及前臂前，前腕环后。 |
| `arms/arm_right/hand/palm` | `arms/arm_right/hand/palm · 47` | `{200c3572-9ad2-4ffa-a623-6a3468ef3d5a}` | 47 | 完整右掌在指根及前臂前，前腕环后。 |
| `arms/arm_left/bracelet_pink_front` | `arms/arm_left/bracelet_pink_front · 48` | `{cc984a9f-90dd-47c4-9a1f-6d8f4fc45385}` | 48 | 左粉前环在左掌和前臂前、铃与绿环后，与后段夹腕。 |
| `arms/arm_right/bracelet_pink_front` | `arms/arm_right/bracelet_pink_front · 49` | `{62da9d87-bf9a-4e47-90ac-f6bbb66aa834}` | 49 | 右粉前环在右腕前、米色前环后，与粉后段夹腕。 |
| `arms/arm_left/bell` | `arms/arm_left/bell · 50` | `{be5e6a5d-2c6c-41cf-ac52-c51b4c3e6506}` | 50 | 完整腕铃在粉环、腕肤前，绿前环后。 |
| `arms/arm_left/bracelet_green_front` | `arms/arm_left/bracelet_green_front · 51` | `{6436352a-2394-4d95-9d63-29aa99d12d10}` | 51 | 完整左绿前环位于腕、粉环和铃前，与后环夹腕。 |
| `arms/arm_right/bracelet_cream_front` | `arms/arm_right/bracelet_cream_front · 52` | `{4599cab0-d826-47c3-8d8c-052bff109872}` | 52 | 完整右米色前环在腕与粉环前，与后环夹腕。 |
| `head_accessories/hair_tie_back` | `head_accessories/hair_tie_back · 56` | `{bec7d35b-d3f5-43b5-bd73-310370f76db8}` | 56 | 完整发圈后段在前辫57和发圈前段88后，默认由实体辫束与前结遮挡，只在接合处露出环带窄侧壁。 |
| `hair/braid_right` | `hair/braid_right · 57` | `{7ec20722-d649-4c5d-a2b2-e397518a1a91}` | 57 | y1160–1172 曲面接合区以下的前辫与散尾，位于胸肩前、右耳罩后；与后根共同归属和运动。 |
| `headphones/earcups/earcup_left` | `headphones/earcups/earcup_left · 58` | `{2639399b-3c81-44bf-bbae-7a99b504067a}` | 58 | 完整左耳罩在肩胸、辫、颈侧接头前，脸与前发后。 |
| `headphones/earcups/earcup_right` | `headphones/earcups/earcup_right · 59` | `{31dc6e0d-eb86-4c25-9059-a3320e3d2c2b}` | 59 | 完整右耳罩在肩胸、颈侧接头前，脸与前发后。 |
| `face/face_base` | `face/face_base · 60` | `{c5e8fe08-3521-424a-92ea-bd0175d5699e}` | 60 | 完整脸底在颈、耳罩、后发前，在眼眉、嘴和前发后；普通肤色不带邻件投影。 |
| `face/mouth/mouth_interior` | `face/mouth/mouth_interior · 61` | `{4090f6dd-0c3e-40fe-aaa8-222ee0b797db}` | 61 | 完整口腔底在舌与牙后，在脸前；口内组原生闭合蒙版默认关闭。 |
| `face/mouth/tongue` | `face/mouth/tongue · 62` | `{63381381-ebaf-4c76-9698-6bfe5eed5fea}` | 62 | 完整舌在口腔底前、上下牙后，共用口内组闭合显隐。 |
| `face/mouth/lower_teeth` | `face/mouth/lower_teeth · 63` | `{1eb2cba2-e7cf-4e4b-8eb9-187e8a89f1a9}` | 63 | 完整下牙在舌与口腔前、上牙后，共用口内组蒙版。 |
| `face/mouth/upper_teeth` | `face/mouth/upper_teeth · 64` | `{271a6c9a-d4e1-4715-bf32-2cc02b652c8b}` | 64 | 完整上牙在下牙、舌和口腔前，唇后，共用口内组蒙版。 |
| `face/eyes/eye_left/sclera` | `face/eyes/eye_left/sclera · 65` | `{53527ce6-6279-4b65-b095-20ccd6b51736}` | 65 | 左眼白在脸前、虹膜和上睫毛后，上睫毛直接压眼白。 |
| `face/eyes/eye_right/sclera` | `face/eyes/eye_right/sclera · 66` | `{4eb413da-b64e-4872-8f98-0d4ba6c229cf}` | 66 | 右眼白在脸前、虹膜和上睫毛后。 |
| `face/eyes/eye_left/iris` | `face/eyes/eye_left/iris · 67` | `{5e95287f-7deb-4846-88c1-8a77b532f96d}` | 67 | 完整左虹膜及暗外缘在眼白前、高光与上睫毛后。 |
| `face/eyes/eye_right/iris` | `face/eyes/eye_right/iris · 68` | `{154f9392-c80c-4cab-89bf-11018dc5c1ae}` | 68 | 完整右虹膜及暗外缘在右眼白前、高光与上睫毛后。 |
| `face/eyes/eye_left/highlight` | `face/eyes/eye_left/highlight · 69` | `{87b6f45a-719b-4ae3-b153-948f662ef2a0}` | 69 | 左独立高光在虹膜前、上睫毛后。 |
| `face/eyes/eye_right/highlight` | `face/eyes/eye_right/highlight · 70` | `{76ff017e-0413-4eb0-bec1-554779ccf74a}` | 70 | 右独立高光在虹膜前、上睫毛后。 |
| `face/eyes/eye_left/upper_eyelid` | `face/eyes/eye_left/upper_eyelid · 71` | `{a61431b0-9b09-469f-9d67-c31fcffa709b}` | 71 | 完整上睑主体与眼白搭接段，发缘下的其余睫毛。 |
| `face/eyes/eye_right/upper_eyelid` | `face/eyes/eye_right/upper_eyelid · 72` | `{49a414b7-a095-4114-8a8c-088680a69a7b}` | 72 | 完整上睑主体与眼白搭接段，发缘下的其余睫毛。 |
| `face/eyes/eye_left/eyelid_crease` | `face/eyes/eye_left/eyelid_crease · 73` | `{17e49c07-8ff5-45d7-ab23-fdf3f552be09}` | 73 | 左上睑褶线在脸前、前发后，独立五官线。 |
| `face/eyes/eye_right/eyelid_crease` | `face/eyes/eye_right/eyelid_crease · 74` | `{31ff185f-642d-4fe0-aa98-edc11827efcc}` | 74 | 右上睑褶线在脸前、前发后。 |
| `face/nose` | `face/nose · 75` | `{5fc42f9d-cf87-4f75-8abf-d77452d553f8}` | 75 | 鼻部自体形状及线在脸前，保持独立。 |
| `face/blush_left` | `face/blush_left · 76` | `{8b19defd-990c-4af9-8ed2-dcbcc6ad0236}` | 76 | 左颊红底与斜线归同一件，在脸前、侧发后。 |
| `face/blush_right` | `face/blush_right · 77` | `{f93b498b-821f-4091-89fe-c6a6d77e1b67}` | 77 | 右颊红底与斜线归同一件，在脸前、侧发后。 |
| `face/mouth/lower_lip` | `face/mouth/lower_lip · 78` | `{5c9a193a-cdd9-421c-ac27-16a32d671c3f}` | 78 | 完整下唇在口内前，脸前，上唇后。 |
| `face/mouth/upper_lip` | `face/mouth/upper_lip · 79` | `{bd0bd86e-cc38-4e98-a099-b3fbe37e1b7c}` | 79 | 完整上唇在下唇与口内前，独立闭合嘴线。 |
| `face/eyebrows/eyebrow_left` | `face/eyebrows/eyebrow_left · 80` | `{1977e367-295d-4f46-81bd-0116744d651d}` | 80 | 左整眉中裸肤区域的普通绘画分片，在脸前、前发后。 |
| `face/eyebrows/eyebrow_right` | `face/eyebrows/eyebrow_right · 81` | `{64264f13-ddd7-4657-8aa2-0eeead1e05a0}` | 81 | 右整眉中裸肤区域的普通绘画分片，在脸前、前发后。 |
| `hair/side_hair/side_hair_left` | `hair/side_hair/side_hair_left · 82` | `{eb773613-1592-4558-8ea6-f94cfda83f69}` | 82 | 完整左侧发在脸与五官前、刘海后，保留真实尖梢与回卷。 |
| `hair/side_hair/side_hair_right` | `hair/side_hair/side_hair_right · 83` | `{98b8ad6f-a7ac-42cf-86c6-75f51d0ca95b}` | 83 | 完整右侧发在脸与五官前、刘海后，发翼与下方细缕共同归属。 |
| `hair/bangs` | `hair/bangs · 84` | `{f63ad3ef-0f78-4ec1-8367-29531f795d5e}` | 84 | 完整刘海在侧发、脸和五官前，眉发面分片84.1/84.2后。 |
| `face/eyebrows/eyebrow_left` | `face/eyebrows/eyebrow_left · 84.1` | `{a501582b-989a-43c4-b001-6eefa5b66b5b}` | 84.1 | 同眉与刘海和左侧发相交的棕红眉线普通分片，在发面前；依本侧原图恢复厚薄和收笔，像素仍归左眉。 |
| `face/eyebrows/eyebrow_right` | `face/eyebrows/eyebrow_right · 84.2` | `{226db5be-407a-4f77-972b-04d55003912f}` | 84.2 | 同眉与刘海和右侧发相交的棕红眉线普通分片，位于发面前，保留本侧原图长度、弧度和渐隐。 |
| `face/eyes/eye_left/upper_eyelid` | `face/eyes/eye_left/upper_eyelid · 84.31` | `{76be5a58-b073-4665-9bdc-0dce9f021cfd}` | 84.31 | 画面右侧外眼角跨过侧发的细长睫梢，约 x1585–1615、y850–872。 |
| `face/eyes/eye_right/upper_eyelid` | `face/eyes/eye_right/upper_eyelid · 84.32` | `{ae396887-f161-49cd-9b72-74834cc52a98}` | 84.32 | 画面左侧外眼角两枚越过侧发的短红睫尖，约 x1217–1235、y855–880。 |
| `head_accessories/hair_bell` | `head_accessories/hair_bell · 85` | `{d53bce1e-452b-48b7-b51a-b8228a9d69cf}` | 85 | 完整发铃在侧发与耳后层前，狸下颌前缘和双爪后。 |
| `head_accessories/tanuki_ornament/tanuki_body` | `head_accessories/tanuki_ornament/tanuki_body · 85.5` | `{a5129ab9-ba85-43c5-8558-d1d8d966f11e}` | 85.5 | 原图下颌前缘的普通绘画分片，覆盖前发及后发根，位于双爪后；中央 x1362..1472 的 y386..396 归此前片，与其下方已有前缘连续。仅移动狸饰自身像素，两个深度共同运动，不使用接合蒙版。 |
| `head_accessories/tanuki_ornament/paw/paw_left` | `head_accessories/tanuki_ornament/paw/paw_left · 86` | `{392dae7e-1628-4e88-bfd8-18f9d5aaba78}` | 86 | 完整左狸爪在狸下颌、角色耳与头发前。 |
| `head_accessories/tanuki_ornament/paw/paw_right` | `head_accessories/tanuki_ornament/paw/paw_right · 87` | `{b9888256-2622-445f-9ff3-92651a1d41f4}` | 87 | 完整右狸爪在狸下颌、角色耳与头发前。 |
| `head_accessories/hair_tie_front` | `head_accessories/hair_tie_front · 88` | `{60899a13-b77b-4de5-91d4-823d81129f25}` | 88 | 完整发圈前段在前辫57前，与后段夹发束。 |
| `legs/leg_right/anklet_front` | `legs/leg_right/anklet_front · 90` | `{aa2c4766-cdc6-4599-a48c-3492f7119356}` | 90 | 完整右踝前环与铃在裸腿和后环前。 |

## 生成、复用和画法

- 第一轮通过单件透明颜色参考和三色控制图分别重新生成躯干基础、左前臂、右前臂、左掌和右掌。按原比例配准后在 Krita 内修接两端，肩、下腹、衣边和其他局部使用原生笔刷或橡皮。
- 右耳内面 17 来源于 16 对侧镜像，双侧分别复配准。右拇指 43 保留左拇指 42 镜像底画并修接根部。狸饰右爪 87 仍使用左爪 86 镜像。
- 第一轮对照原图调整两处尾缘负形、双踝环和画面左腕环的回转、两肩和双手接头、实际唇缘、下腹帽及裤腰交界。手指和腿环仍按逻辑 part 独显。

## 现行蒙版

左右眼白、虹膜、高光保留各自原生开口蒙版。口腔、舌、上下牙四层共用口内组闭口蒙版。参考状态下七张蒙版均启用。

| 所属图层或组 | 蒙版 | UUID | 控制范围 |
| --- | --- | --- | --- |
| `face/mouth · 口内 · 61–64` | `闭口 · 上下唇开口` | `{33c66e97-ea37-47cf-8686-b210791d3178}` | 口内组，由上下唇共同边界控制默认闭合 |
| `face/eyes/eye_left/sclera · 65` | `eye_left · 眼睛开口` | `{0fd3086b-53ea-4efb-af18-c6a4166a6569}` | 该侧上眼睑内缘与眼白下缘之间 |
| `face/eyes/eye_right/sclera · 66` | `eye_right · 眼睛开口` | `{446694de-60c8-4676-b852-8e8ce99d1d86}` | 该侧上眼睑内缘与眼白下缘之间 |
| `face/eyes/eye_left/iris · 67` | `eye_left · 眼睛开口` | `{f7098ac4-dfe9-4364-b023-4debd9619abb}` | 该侧上眼睑内缘与眼白下缘之间 |
| `face/eyes/eye_right/iris · 68` | `eye_right · 眼睛开口` | `{ea7608a7-17d5-4d71-967b-3d0289e8ceab}` | 该侧上眼睑内缘与眼白下缘之间 |
| `face/eyes/eye_left/highlight · 69` | `eye_left · 眼睛开口` | `{52a522fc-c515-4c9f-a947-25e3f10c1909}` | 该侧上眼睑内缘与眼白下缘之间 |
| `face/eyes/eye_right/highlight · 70` | `eye_right · 眼睛开口` | `{b2b7239b-de4d-497f-b90a-680ccf0a725f}` | 该侧上眼睑内缘与眼白下缘之间 |

后腿环、双小指和辫尾发绳后片使用前方实际绘画层覆盖。四张原整件透明度蒙版已移除。默认闭口蒙版重开后测试通过，全部蒙版的全画布像素与保存前一致。

[画面左眼开口](repair-evidence/repair-02/eye-screen-left.png) · [画面右眼开口](repair-evidence/repair-02/eye-screen-right.png) · [闭口与口内](repair-evidence/repair-02/mouth-openings.png) · [实体遮挡测量](repair-evidence/repair-01/geometry_acceptance.json)

## 第一轮局部验收索引

| 范围 | 独显、隐藏上层和默认合成对照 |
| --- | --- |
| 画面左耳灰缝 | [R01](repair-evidence/repair-01/R01.png) |
| 画面右耳灰缝 | [R02](repair-evidence/repair-01/R02.png) |
| 耳机颈侧接头 | [R03](repair-evidence/repair-01/R03.png) |
| 胸廓和胸片归属 | [R04](repair-evidence/repair-01/R04.png) |
| 腹腰与裤口 | [R05](repair-evidence/repair-01/R05.png) |
| 画面左肘 | [R06](repair-evidence/repair-01/R06.png) |
| 画面右肘 | [R07](repair-evidence/repair-01/R07.png) |
| 画面左腕 | [R08](repair-evidence/repair-01/R08.png) |
| 画面右腕 | [R09](repair-evidence/repair-01/R09.png) |
| 画面左掌、食指和拇指 | [R10](repair-evidence/repair-01/R10.png) |
| 画面右掌、食指和拇指 | [R11](repair-evidence/repair-01/R11.png) |
| 双踝环回转 | [R12](repair-evidence/repair-01/R12.png) |
| 腿间尾缘 | [R13](repair-evidence/repair-01/R13.png) |
| 大腿外侧尾肩 | [R14](repair-evidence/repair-01/R14.png) |
| 画面左肩辫后 | [R15](repair-evidence/repair-01/R15.png) |
| 画面右肩耳罩后 | [R16](repair-evidence/repair-01/R16.png) |
| 腿环后弧全闭蒙版 | [R17](repair-evidence/repair-01/R17.png) |
| 画面左手小指全闭蒙版 | [R18](repair-evidence/repair-01/R18.png) |
| 画面右手小指全闭蒙版 | [R19](repair-evidence/repair-01/R19.png) |
| 辫尾后绳全闭蒙版 | [R20](repair-evidence/repair-01/R20.png) |
| 上下唇闭口边 | [R21](repair-evidence/repair-01/R21.png) |
| 画面左腕两环 | [R22](repair-evidence/repair-01/R22.png) |

默认合成 SHA-256 为 `e8d8fece50d23cd42d1d5ae9c62ddc85b5cb571d00a6fe422ff4e48c5214acc9`。同目录 RGBA PNG 与 KRA 默认合成的可见像素与透明度一致。原评审使用的参考为 `part-layering/references/base-subject.png`。


## 第二轮局部验收索引

| 范围 | 独显、隐藏上层与默认装配 |
| --- | --- |
| 腰部断行和裤口 | [R01](repair-evidence/repair-02/R01.png) |
| 胸片下弧与下带 | [R02](repair-evidence/repair-02/R02.png) |
| 颈根和锁骨 | [R03](repair-evidence/repair-02/R03.png) |
| 画面左肩 | [R04](repair-evidence/repair-02/R04.png) |
| 画面右肩 | [R05](repair-evidence/repair-02/R05.png) |
| 画面左肘 | [R06](repair-evidence/repair-02/R06.png) |
| 画面右肘 | [R07](repair-evidence/repair-02/R07.png) |
| 画面左腕 | [R08](repair-evidence/repair-02/R08.png) |
| 画面右腕 | [R09](repair-evidence/repair-02/R09.png) |
| 画面左掌和指根 | [R10](repair-evidence/repair-02/R10.png) |
| 画面右手虎口 | [R11](repair-evidence/repair-02/R11.png) |
| 画面左兽耳毛 | [R12](repair-evidence/repair-02/R12.png) |
| 画面左耳罩 | [R13](repair-evidence/repair-02/R13.png) |
| 尾巴首束 | [R14](repair-evidence/repair-02/R14.png) |
