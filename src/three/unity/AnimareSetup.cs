// Made by Animare (Export to Unity > Add physics setup). Exporting again replaces this file.
//
// Turns every "<name>_setup.json" that Animare exported, with the .fbx beside it, into a prefab: cloth and hair, outfits,
// materials and an animator. It does so by itself after importing; Tools > Animare > Set Up Characters Again repeats it.
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using UnityEditor;
using UnityEditor.Animations;
using UnityEngine;
using UnityEngine.Rendering;

public class AnimareSetup : AssetPostprocessor
{
    const string Suffix = "_setup.json";
    const int Version = 1;

    [Serializable] class Setup { public string kind, name, model, worn; public int version; public string[] outfits, bones; public string boneAt; public PartInfo[] parts; public GarmentInfo[] garments; }
    [Serializable] class PartInfo { public string mesh; public string[] outfits; public MaterialInfo[] materials; }
    [Serializable] class MaterialInfo { public float opacity, cutoff, smoothness, metallic; public bool transparent, doubleSided; }
    [Serializable] class LimbInfo { public int from, to, region; public float[] tip; }
    [Serializable] class VertexInfo { public string mesh, at, uv, count, guide, weight; }
    [Serializable] class GarmentInfo
    {
        public string name;
        public string[] outfits;
        public float amount, stiffness, drag, gravity, carry, range, together, turn, locks, unit;
        public float[] up;
        public int count, near;
        public string at, boneStart, bone, boneWeight, order, parent, held, region, neighbours, limit, vary, wall, hits, hitStart;
        public LimbInfo[] limbs;
        public VertexInfo[] parts;
    }

    // --- when ---------------------------------------------------------------------------------------------

    [InitializeOnLoadMethod]
    static void AfterLoading() => EditorApplication.delayCall += () => SetUpAll(false); // the first import: these scripts were not there yet

    static void OnPostprocessAllAssets(string[] imported, string[] deleted, string[] moved, string[] movedFrom)
    {
        // the settings, or the model that belongs to them
        bool ours(string p) => p.EndsWith(Suffix, StringComparison.OrdinalIgnoreCase)
            || p.EndsWith(".fbx", StringComparison.OrdinalIgnoreCase) && File.Exists(p.Substring(0, p.Length - 4) + Suffix);
        if (imported.Any(ours)) EditorApplication.delayCall += () => SetUpAll(false);
    }

    [MenuItem("Tools/Animare/Set Up Characters Again")]
    static void Again() => SetUpAll(true);

    /// <summary>again: also those that are up to date.</summary>
    public static void SetUpAll(bool again)
    {
        if (EditorApplication.isPlayingOrWillChangePlaymode) return;
        foreach (var guid in AssetDatabase.FindAssets("_setup t:TextAsset"))
        {
            var path = AssetDatabase.GUIDToAssetPath(guid);
            if (!path.EndsWith(Suffix, StringComparison.OrdinalIgnoreCase)) continue;
            try { SetUp(path, again); }
            catch (Exception e) { Debug.LogError($"Animare: could not set up {path}. {e}"); }
        }
    }

    // AnimareCloth.compute, which moves the vertices on the graphics card.
    static string FollowPath() => AssetDatabase.FindAssets("AnimareCloth t:ComputeShader").Select(AssetDatabase.GUIDToAssetPath).FirstOrDefault(p => Path.GetFileName(p) == "AnimareCloth.compute");

    // Set up by an older export, which did not have it yet.
    static bool LacksFollow(AnimareClothData data, string prefabPath)
    {
        if (data.garments.Length == 0) return false;
        string follow = FollowPath();
        return follow != null && !AssetDatabase.GetDependencies(prefabPath, false).Contains(follow);
    }

    // --- one character ------------------------------------------------------------------------------------

    static void SetUp(string path, bool again)
    {
        string stem = path.Substring(0, path.Length - Suffix.Length);
        string folder = Path.GetDirectoryName(path).Replace('\\', '/');
        string dataPath = stem + "_Cloth.asset", prefabPath = stem + ".prefab";
        var data = AssetDatabase.LoadAssetAtPath<AnimareClothData>(dataPath);
        string source = Version + ":" + AssetDatabase.GetAssetDependencyHash(path) + AssetDatabase.GetAssetDependencyHash(stem + ".fbx");
        if (!again && data != null && data.source == source && File.Exists(prefabPath) && !LacksFollow(data, prefabPath)) return;

        var text = AssetDatabase.LoadAssetAtPath<TextAsset>(path);
        if (text == null || !text.text.Contains("\"animare-setup\"")) return;
        var setup = JsonUtility.FromJson<Setup>(text.text);
        if (setup.version > Version) Debug.LogWarning($"Animare: {path} is from a newer version of Animare.");
        var model = AssetDatabase.LoadAssetAtPath<GameObject>(folder + "/" + setup.model);
        if (model == null) return; // it comes right after; its import brings us back

        var newData = ScriptableObject.CreateInstance<AnimareClothData>();
        newData.source = source;
        var warnings = FillCloth(newData, setup, model);
        if (data == null) { data = newData; AssetDatabase.CreateAsset(data, dataPath); }
        else { EditorUtility.CopySerialized(newData, data); data.name = Path.GetFileNameWithoutExtension(dataPath); EditorUtility.SetDirty(data); UnityEngine.Object.DestroyImmediate(newData); }

        bool isNew = !File.Exists(prefabPath);
        var root = isNew ? (GameObject)PrefabUtility.InstantiatePrefab(model) : PrefabUtility.LoadPrefabContents(prefabPath);
        try
        {
            var nodes = Nodes(root);
            var skinned = root.GetComponentsInChildren<SkinnedMeshRenderer>(true);
            if (data.garments.Length > 0)
            {
                var cloth = GetOrAdd<AnimareCloth>(root);
                cloth.data = data;
                string follow = FollowPath();
                if (follow != null) cloth.follow = AssetDatabase.LoadAssetAtPath<ComputeShader>(follow);
                cloth.bones = data.bones.Select(b => nodes.TryGetValue(b, out var t) ? t : null).ToArray();
                var moving = new HashSet<string>(data.garments.SelectMany(g => g.parts).Select(p => p.mesh));
                cloth.renderers = skinned.Where(r => moving.Contains(r.name)).ToArray();
            }
            else if (root.TryGetComponent<AnimareCloth>(out var none)) UnityEngine.Object.DestroyImmediate(none);
            var renderers = root.GetComponentsInChildren<Renderer>(true);
            if (setup.outfits.Length > 0)
            {
                var outfits = GetOrAdd<AnimareOutfits>(root);
                string worn = isNew || !setup.outfits.Contains(outfits.Worn) ? setup.worn : outfits.Worn;
                outfits.outfits = setup.outfits;
                outfits.parts = setup.parts.Where(p => p.outfits.Length > 0)
                    .Select(p => new AnimareOutfits.Part { renderer = renderers.FirstOrDefault(r => r.name == p.mesh), outfits = p.outfits })
                    .Where(p => p.renderer != null).ToArray();
                outfits.Wear(worn);
            }
            Materials(folder, setup, renderers);
            var animator = root.GetComponent<Animator>();
            if (animator != null && animator.runtimeAnimatorController == null) animator.runtimeAnimatorController = Controller(stem, folder + "/" + setup.model);
            PrefabUtility.SaveAsPrefabAsset(root, prefabPath);
        }
        finally
        {
            if (isNew) UnityEngine.Object.DestroyImmediate(root);
            else PrefabUtility.UnloadPrefabContents(root);
        }
        AssetDatabase.SaveAssets();
        foreach (var w in warnings) Debug.LogWarning($"Animare: {setup.name}: {w}", data);
        Debug.Log($"Animare: {prefabPath} is ready ({data.garments.Length} moving pieces of cloth and hair, {setup.outfits.Length} outfits).", AssetDatabase.LoadAssetAtPath<GameObject>(prefabPath));
    }

    static T GetOrAdd<T>(GameObject o) where T : Component => o.TryGetComponent<T>(out var c) ? c : o.AddComponent<T>();

    static Dictionary<string, Transform> Nodes(GameObject root)
    {
        var nodes = new Dictionary<string, Transform>();
        foreach (var t in root.GetComponentsInChildren<Transform>(true)) if (!nodes.ContainsKey(t.name)) nodes[t.name] = t;
        return nodes;
    }

    // --- cloth --------------------------------------------------------------------------------------------

    static float[] Floats(string s) { var b = Convert.FromBase64String(s ?? ""); var a = new float[b.Length / 4]; Buffer.BlockCopy(b, 0, a, 0, a.Length * 4); return a; }
    static int[] Ints(string s) { var b = Convert.FromBase64String(s ?? ""); var a = new int[b.Length / 4]; Buffer.BlockCopy(b, 0, a, 0, a.Length * 4); return a; }
    static Vector3[] Points(string s) { var f = Floats(s); var a = new Vector3[f.Length / 3]; for (int i = 0; i < a.Length; i++) a[i] = new Vector3(f[3 * i], f[3 * i + 1], f[3 * i + 2]); return a; }

    static List<string> FillCloth(AnimareClothData data, Setup setup, GameObject model)
    {
        var warnings = new List<string>();
        data.bones = setup.bones;
        data.garments = new AnimareClothData.Garment[0];
        data.restBones = new Matrix4x4[0];
        if (setup.garments.Length == 0) return warnings;

        // Where each bone is while the meshes have the shape they were made in.
        var toRoot = model.transform.worldToLocalMatrix;
        var skinned = new Dictionary<string, SkinnedMeshRenderer>();
        var rest = new Dictionary<string, Matrix4x4>();
        foreach (var r in model.GetComponentsInChildren<SkinnedMeshRenderer>(true))
        {
            skinned[r.name] = r;
            var binds = r.sharedMesh.bindposes;
            var fromRoot = (toRoot * r.transform.localToWorldMatrix).inverse;
            for (int i = 0; i < r.bones.Length && i < binds.Length; i++)
                if (r.bones[i] != null && !rest.ContainsKey(r.bones[i].name)) rest[r.bones[i].name] = binds[i] * fromRoot;
        }
        var nodes = Nodes(model);
        data.restBones = new Matrix4x4[setup.bones.Length];
        for (int i = 0; i < setup.bones.Length; i++)
        {
            string name = setup.bones[i];
            if (rest.TryGetValue(name, out var m)) data.restBones[i] = m;
            else if (nodes.TryGetValue(name, out var t)) data.restBones[i] = t.worldToLocalMatrix * model.transform.localToWorldMatrix;
            else throw new Exception($"the bone \"{name}\" is not in the model");
        }

        // Unity's axes are a mirror image of Animare's. Which one shows in where the bones are.
        var file = Points(setup.boneAt);
        var here = data.restBones.Select(m => m.inverse.MultiplyPoint3x4(Vector3.zero)).ToArray();
        var map = FindAxes(file, here, out float off);
        if (off > 0.01f) warnings.Add($"the skeleton is up to {off * 100:0.#} cm away from where Animare had it, so cloth may sit wrong.");

        var garments = new List<AnimareClothData.Garment>();
        foreach (var g in setup.garments)
        {
            var walls = Floats(g.wall);
            for (int i = 0; i + 3 < walls.Length; i += 4)
            {
                var n = map.MultiplyVector(new Vector3(walls[i], walls[i + 1], walls[i + 2]));
                walls[i] = n.x; walls[i + 1] = n.y; walls[i + 2] = n.z;
            }
            var made = new AnimareClothData.Garment
            {
                name = g.name, outfits = g.outfits,
                amount = g.amount, stiffness = g.stiffness, drag = g.drag, gravity = g.gravity, carry = g.carry, range = g.range,
                together = g.together, turn = g.turn, locks = g.locks,
                unit = g.unit, up = map.MultiplyVector(new Vector3(g.up[0], g.up[1], g.up[2])), count = g.count, near = g.near,
                at = Points(g.at).Select(map.MultiplyPoint3x4).ToArray(),
                boneStart = Ints(g.boneStart), bone = Ints(g.bone), boneWeight = Floats(g.boneWeight),
                order = Ints(g.order), parent = Ints(g.parent), held = Ints(g.held), region = Ints(g.region), neighbours = Ints(g.neighbours),
                hitStart = Ints(g.hitStart), limit = Floats(g.limit), vary = Floats(g.vary), wall = walls, hits = Floats(g.hits),
                limbs = g.limbs.Select(l => new AnimareClothData.Limb { from = l.from, to = l.to, region = l.region, tip = map.MultiplyPoint3x4(new Vector3(l.tip[0], l.tip[1], l.tip[2])) }).ToArray(),
            };
            var parts = new List<AnimareClothData.Part>();
            foreach (var p in g.parts)
            {
                if (!skinned.TryGetValue(p.mesh, out var renderer)) { warnings.Add($"the part \"{p.mesh}\" is not in the model."); continue; }
                var part = Match(p, renderer.sharedMesh, toRoot * renderer.transform.localToWorldMatrix, map, out int lost);
                if (lost > 0) warnings.Add($"{lost} of {Ints(p.count).Length} moving points of \"{p.mesh}\" were not found in the model.");
                if (part.vertex.Length > 0) parts.Add(part);
            }
            made.parts = parts.ToArray();
            garments.Add(made);
        }
        data.garments = garments.ToArray();
        return warnings;
    }

    static Matrix4x4 FindAxes(Vector3[] from, Vector3[] to, out float worst)
    {
        Vector3 a = Vector3.zero, b = Vector3.zero;
        for (int i = 0; i < from.Length; i++) { a += from[i] / from.Length; b += to[i] / from.Length; }
        var best = Matrix4x4.identity;
        worst = float.MaxValue;
        int[][] orders = { new[] { 0, 1, 2 }, new[] { 0, 2, 1 }, new[] { 1, 0, 2 }, new[] { 1, 2, 0 }, new[] { 2, 0, 1 }, new[] { 2, 1, 0 } };
        foreach (var order in orders)
            for (int signs = 0; signs < 8; signs++)
            {
                var m = Matrix4x4.zero;
                for (int k = 0; k < 3; k++) m[k, order[k]] = (signs >> k & 1) == 0 ? 1 : -1;
                m[3, 3] = 1;
                if (m.determinant > 0) continue;
                var move = b - m.MultiplyVector(a);
                m[0, 3] = move.x; m[1, 3] = move.y; m[2, 3] = move.z;
                float far = 0;
                for (int i = 0; i < from.Length; i++) far = Mathf.Max(far, (m.MultiplyPoint3x4(from[i]) - to[i]).magnitude);
                if (far < worst) { worst = far; best = m; }
            }
        return best;
    }

    // An .fbx does not keep the order of the vertices: find each again by its place, and its UV where several share one.
    static AnimareClothData.Part Match(VertexInfo info, Mesh mesh, Matrix4x4 toCharacter, Matrix4x4 map, out int lost)
    {
        const float cell = 0.001f, near = 0.0002f;
        var at = Points(info.at);
        var uv = Floats(info.uv);
        int[] count = Ints(info.count), guide = Ints(info.guide);
        var weight = Floats(info.weight);
        var first = new int[count.Length + 1];
        for (int i = 0; i < count.Length; i++) first[i + 1] = first[i] + count[i];
        var grid = new Dictionary<Vector3Int, List<int>>();
        Vector3Int Cell(Vector3 p) => Vector3Int.FloorToInt(p / cell);
        for (int i = 0; i < at.Length; i++)
        {
            at[i] = map.MultiplyPoint3x4(at[i]);
            var c = Cell(at[i]);
            if (!grid.TryGetValue(c, out var list)) grid[c] = list = new List<int>();
            list.Add(i);
        }
        var points = mesh.vertices;
        var uvs = mesh.uv;
        bool byUv = uv.Length == 2 * at.Length && uvs.Length == points.Length;
        List<int> vertex = new List<int>(), start = new List<int> { 0 }, guides = new List<int>();
        var weights = new List<float>();
        var found = new HashSet<Vector3Int>();
        for (int v = 0; v < points.Length; v++)
        {
            var p = toCharacter.MultiplyPoint3x4(points[v]);
            var c = Cell(p);
            int best = -1;
            float least = float.MaxValue;
            for (int k = 0; k < 27; k++)
            {
                if (!grid.TryGetValue(c + new Vector3Int(k % 3 - 1, k / 3 % 3 - 1, k / 9 - 1), out var list)) continue;
                foreach (int i in list)
                {
                    float d = (at[i] - p).magnitude;
                    if (d > near) continue;
                    if (byUv) d += 0.01f * (Mathf.Abs(uv[2 * i] - uvs[v].x) + Mathf.Abs(uv[2 * i + 1] - uvs[v].y));
                    if (d < least) { least = d; best = i; }
                }
            }
            if (best < 0) continue;
            found.Add(Vector3Int.RoundToInt(at[best] / near));
            vertex.Add(v);
            for (int e = first[best]; e < first[best + 1]; e++) { guides.Add(guide[e]); weights.Add(weight[e]); }
            start.Add(guides.Count);
        }
        lost = at.Count(p => !found.Contains(Vector3Int.RoundToInt(p / near)));
        return new AnimareClothData.Part { mesh = info.mesh, meshToCharacter = toCharacter, vertex = vertex.ToArray(), start = start.ToArray(), guide = guides.ToArray(), weight = weights.ToArray() };
    }

    // --- materials and animator ---------------------------------------------------------------------------

    // Copies that can be edited. One that is there already is left as it is, so changes made in Unity survive a new export.
    static void Materials(string folder, Setup setup, Renderer[] renderers)
    {
        var made = new Dictionary<Material, Material>();
        foreach (var part in setup.parts)
        {
            var renderer = renderers.FirstOrDefault(r => r.name == part.mesh);
            if (renderer == null || part.materials.Length == 0) continue;
            var list = renderer.sharedMaterials;
            for (int i = 0; i < list.Length; i++)
            {
                if (list[i] == null || AssetDatabase.GetAssetPath(list[i]).EndsWith(".mat")) continue;
                if (!made.TryGetValue(list[i], out var copy))
                {
                    string dir = folder + "/Materials";
                    if (!AssetDatabase.IsValidFolder(dir)) AssetDatabase.CreateFolder(folder, "Materials");
                    string file = $"{dir}/{setup.name}_{string.Concat(list[i].name.Select(c => Path.GetInvalidFileNameChars().Contains(c) ? '_' : c))}.mat";
                    copy = AssetDatabase.LoadAssetAtPath<Material>(file);
                    if (copy == null)
                    {
                        copy = new Material(list[i]);
                        Adjust(copy, part.materials[Mathf.Min(i, part.materials.Length - 1)]);
                        AssetDatabase.CreateAsset(copy, file);
                    }
                    made[list[i]] = copy;
                }
                list[i] = copy;
            }
            renderer.sharedMaterials = list;
        }
    }

    static void Set(Material m, string name, float value) { if (m.HasProperty(name)) m.SetFloat(name, value); }

    static void Adjust(Material m, MaterialInfo info)
    {
        bool urp = m.HasProperty("_Surface"), cut = info.cutoff > 0, clear = info.transparent && !cut;
        Set(m, "_Smoothness", info.smoothness);
        Set(m, "_Glossiness", info.smoothness);
        Set(m, "_Metallic", info.metallic);
        foreach (var name in new[] { "_BaseColor", "_Color" })
            if (m.HasProperty(name)) { var c = m.GetColor(name); c.a = clear ? info.opacity : 1; m.SetColor(name, c); }
        if (info.doubleSided) { Set(m, "_Cull", 0); m.doubleSidedGI = true; }
        Set(m, "_Cutoff", cut ? info.cutoff : 0.5f);
        if (urp)
        {
            Set(m, "_Surface", clear ? 1 : 0);
            Set(m, "_Blend", 0);
            Set(m, "_AlphaClip", cut ? 1 : 0);
        }
        else Set(m, "_Mode", clear ? 2 : cut ? 1 : 0);
        Set(m, "_SrcBlend", (float)(clear ? BlendMode.SrcAlpha : BlendMode.One));
        Set(m, "_DstBlend", (float)(clear ? BlendMode.OneMinusSrcAlpha : BlendMode.Zero));
        Set(m, "_SrcBlendAlpha", 1);
        Set(m, "_DstBlendAlpha", (float)(clear ? BlendMode.OneMinusSrcAlpha : BlendMode.Zero));
        Set(m, "_ZWrite", clear ? 0 : 1);
        Keyword(m, "_ALPHATEST_ON", cut);
        Keyword(m, "_SURFACE_TYPE_TRANSPARENT", clear && urp);
        Keyword(m, "_ALPHABLEND_ON", clear && !urp);
        Keyword(m, "_ALPHAPREMULTIPLY_ON", false);
        m.SetOverrideTag("RenderType", clear ? "Transparent" : cut ? "TransparentCutout" : "Opaque");
        m.renderQueue = (int)(clear ? RenderQueue.Transparent : cut ? RenderQueue.AlphaTest : RenderQueue.Geometry);
        m.SetShaderPassEnabled("DepthOnly", !clear);
    }

    static void Keyword(Material m, string name, bool on) { if (on) m.EnableKeyword(name); else m.DisableKeyword(name); }

    // Every clip as a state, starting with an idle one where there is one.
    static RuntimeAnimatorController Controller(string stem, string modelPath)
    {
        string path = stem + ".controller";
        var existing = AssetDatabase.LoadAssetAtPath<AnimatorController>(path);
        if (existing != null) return existing;
        var clips = AssetDatabase.LoadAllAssetsAtPath(modelPath).OfType<AnimationClip>().Where(c => !c.name.StartsWith("__preview__")).OrderBy(c => c.name).ToArray();
        if (clips.Length == 0) return null;
        var controller = AnimatorController.CreateAnimatorControllerAtPath(path);
        var states = controller.layers[0].stateMachine;
        foreach (var clip in clips) states.AddState(clip.name).motion = clip;
        var idle = states.states.FirstOrDefault(s => s.state.name.IndexOf("idle", StringComparison.OrdinalIgnoreCase) >= 0).state;
        if (idle != null) states.defaultState = idle;
        return controller;
    }
}
