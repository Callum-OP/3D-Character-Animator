// Made by Animare (Export to Unity > Add physics setup). Exporting again replaces this file.
//
// Cloth and hair as they move in Animare. Guides spread over each garment swing after the pose of the skeleton, and the
// vertices follow the guides next to them. The guides are worked out in jobs (compiled by Burst where it is installed) that
// run beside the rest of the frame, and shown one frame later. The vertices are moved on the graphics card
// (AnimareCloth.compute), just before Unity skins them there, so no mesh is sent to it. That needs GPU skinning (Player
// Settings, the usual setting); without it switch `onGraphicsCard` off: then the processor moves them, which is much slower.
using System;
using System.Collections.Generic;
using Unity.Collections;
using Unity.Collections.LowLevel.Unsafe;
using Unity.Jobs;
using UnityEngine;
using UnityEngine.Rendering;
#if ANIMARE_BURST
using Unity.Burst;
#endif

[DefaultExecutionOrder(1000), DisallowMultipleComponent, AddComponentMenu("Animare/Animare Cloth")]
public class AnimareCloth : MonoBehaviour
{
    const float Step = 1f / 60f;
    const int MaxSteps = 5;
    const float Gravity = 10f;
    const float FarthestJump = 0.6f; // metres in one frame: a teleport, not a movement

    public AnimareClothData data;
    [Tooltip("AnimareCloth.compute. Empty: the processor moves the vertices, which is much slower.")] public ComputeShader follow;
    [Tooltip("Move the vertices on the graphics card. Needs GPU skinning in the Player Settings.")] public bool onGraphicsCard = true;
    [Tooltip("Push of the wind in world space, in metres per second squared (gravity is 10).")] public Vector3 wind;
    [Range(0, 1), Tooltip("How much of the swing shows: to fade it in and out.")] public float blend = 1;
    [Tooltip("Save work while no camera sees the character.")] public bool pauseWhenUnseen = true;
    [HideInInspector] public Transform[] bones = new Transform[0]; // as in data.bones
    [HideInInspector] public SkinnedMeshRenderer[] renderers = new SkinnedMeshRenderer[0];

    AnimareOutfits outfits;
    Shared shared;
    NativeArray<Affine> boneNow, add; // add: of all garments, one after another
    GraphicsBuffer addBuffer;
    readonly List<Garment> garments = new List<Garment>();
    readonly List<Piece> pieces = new List<Piece>();
    int waiting;     // pieces that have no mesh of their own yet
    bool scheduled;

    /// <summary>Start again from the pose, for example after moving the character somewhere else.</summary>
    public void ResetMotion()
    {
        foreach (var g in garments) g.ready = false;
    }

    void OnEnable()
    {
        if (ended || data == null || data.garments == null || bones.Length != data.bones.Length) return;
        foreach (var bone in bones) if (bone == null) { Debug.LogWarning("Animare Cloth: a bone is missing. Import the Animare package again.", this); return; }
        outfits = GetComponent<AnimareOutfits>();
        shared = Shared.Of(data);
        bool gpu = onGraphicsCard && follow != null && SystemInfo.supportsComputeShaders;
        var byName = new Dictionary<string, Piece>();
        for (int i = 0; i < data.garments.Length; i++)
        {
            Garment garment = null;
            foreach (var part in data.garments[i].parts)
            {
                if (part.vertex.Length == 0) continue;
                if (!byName.TryGetValue(part.mesh, out var piece))
                {
                    var renderer = Array.Find(renderers, r => r != null && r.name == part.mesh);
                    if (renderer == null || renderer.sharedMesh == null) continue;
                    var rest = shared.For(renderer.sharedMesh, part.mesh);
                    if (rest == null) continue;
                    byName[part.mesh] = piece = new Piece(renderer, rest, gpu && rest.fitsGraphicsCard);
                    pieces.Add(piece);
                }
                garment ??= new Garment(shared.garments[i]);
                garment.pieces.Add(piece);
                piece.garments.Add(garment);
            }
            if (garment != null) garments.Add(garment);
        }
        if (pieces.Count == 0) return;
        boneNow = new NativeArray<Affine>(bones.Length, Allocator.Persistent);
        add = new NativeArray<Affine>(shared.guides, Allocator.Persistent);
        if (gpu) addBuffer = new GraphicsBuffer(GraphicsBuffer.Target.Structured, shared.guides, 48);
        foreach (var g in garments) g.Use(add);
        waiting = pieces.Count;
        live.Add(this);
    }

    void OnDisable() => Stop();

    void Stop()
    {
        if (!boneNow.IsCreated) { garments.Clear(); pieces.Clear(); return; }
        live.Remove(this);
        foreach (var g in garments) g.Dispose();
        foreach (var p in pieces) p.Dispose();
        garments.Clear();
        pieces.Clear();
        boneNow.Dispose();
        add.Dispose();
        addBuffer?.Dispose();
        addBuffer = null;
        scheduled = false;
    }

    void LateUpdate() => Simulate(Time.deltaTime);

    /// <summary>One frame: shows what the last one worked out and starts on the next. Called by itself after the animation.</summary>
    public void Simulate(float dt)
    {
        if (!boneNow.IsCreated) return;
        if (waiting > 0) // a little each frame, so that starting takes no long frame
        {
            if (pieces[waiting - 1].TakeMesh()) waiting--;
            return;
        }
        if (scheduled) Show();

        bool any = false;
        foreach (var garment in garments)
        {
            bool on = IsOn(garment);
            if (!on && garment.active) garment.Clear();
            if (!on) garment.ready = false;
            garment.active = on;
            any |= on;
        }
        scheduled = any;
        if (!any) return;
        for (int i = 0; i < bones.Length; i++) boneNow[i] = Affine.From(bones[i].localToWorldMatrix);
        foreach (var garment in garments) if (garment.active) garment.Schedule(boneNow, wind, dt);
        JobHandle.ScheduleBatchedJobs();
    }

    void Show()
    {
        foreach (var garment in garments) garment.job.Complete();
        if (addBuffer != null) addBuffer.SetData(add);
        foreach (var piece in pieces)
        {
            if (piece.renderer == null || !piece.renderer.enabled) continue;
            foreach (var g in piece.garments) if (g.active) { piece.Move(follow, add, addBuffer, blend); break; }
        }
        // the ones moved by the processor work side by side
        foreach (var piece in pieces) piece.Finish();
    }

    bool IsOn(Garment garment)
    {
        var names = garment.source.outfits;
        if (outfits != null && names != null && names.Length > 0 && Array.IndexOf(names, outfits.Worn) < 0) return false;
        foreach (var piece in garment.pieces)
        {
            var r = piece.renderer;
            if (r != null && r.enabled && r.gameObject.activeInHierarchy && (r.isVisible || !pauseWhenUnseen)) return true;
        }
        return false;
    }

    /// <summary>Do the work of a first start now, for example while a level loads: for a prefab or a character, and as many at once as `copies`.</summary>
    public void WarmUp(int copies = 1)
    {
        if (ended || data == null || data.garments == null) return;
        var s = Shared.Of(data);
        bool gpu = onGraphicsCard && follow != null && SystemInfo.supportsComputeShaders;
        foreach (var r in renderers)
        {
            var rest = r != null && r.sharedMesh != null ? s.For(r.sharedMesh, r.name) : null;
            rest?.WarmUp(copies, gpu && rest.fitsGraphicsCard);
        }
    }

    // ---- what characters of one model share ------------------------------------------------------------------------

    static readonly List<AnimareCloth> live = new List<AnimareCloth>();
    static readonly Dictionary<AnimareClothData, Shared> known = new Dictionary<AnimareClothData, Shared>();
    static bool ended;

    [RuntimeInitializeOnLoadMethod(RuntimeInitializeLoadType.SubsystemRegistration)]
    static void Begin()
    {
        ended = false;
        Application.quitting -= End;
        Application.quitting += End;
    }

    static void End()
    {
        ended = true;
        while (live.Count > 0) live[live.Count - 1].Stop();
        foreach (var s in known.Values) s.Dispose();
        known.Clear();
    }

    // Everything about a model that never changes: made once, when its first character needs it.
    class Shared : IDisposable
    {
        public readonly GarmentRest[] garments;
        public readonly int guides;
        readonly AnimareClothData data;
        readonly NativeArray<Affine> restBones;
        readonly Dictionary<Mesh, PieceRest> meshes = new Dictionary<Mesh, PieceRest>();

        public static Shared Of(AnimareClothData data)
        {
            if (!known.TryGetValue(data, out var s)) known[data] = s = new Shared(data);
            return s;
        }

        Shared(AnimareClothData data)
        {
            this.data = data;
            restBones = new NativeArray<Affine>(Array.ConvertAll(data.restBones, Affine.From), Allocator.Persistent);
            garments = new GarmentRest[data.garments.Length];
            for (int i = 0; i < garments.Length; i++)
            {
                garments[i] = new GarmentRest(data.garments[i], restBones, guides);
                guides += data.garments[i].count;
            }
        }

        public PieceRest For(Mesh mesh, string name)
        {
            if (!meshes.TryGetValue(mesh, out var rest)) meshes[mesh] = rest = mesh.isReadable ? new PieceRest(mesh, name, data, garments) : null;
            return rest != null && rest.any ? rest : null;
        }

        public void Dispose()
        {
            foreach (var g in garments) g.Dispose();
            foreach (var m in meshes.Values) m?.Dispose();
            restBones.Dispose();
        }
    }

    class GarmentRest : IDisposable
    {
        public readonly AnimareClothData.Garment source;
        public readonly int first; // its first guide among those of all garments
        public readonly SwingJob job;
        readonly List<IDisposable> owned = new List<IDisposable>();

        NativeArray<T> Keep<T>(T[] values) where T : struct { var a = new NativeArray<T>(values, Allocator.Persistent); owned.Add(a); return a; }

        public GarmentRest(AnimareClothData.Garment s, NativeArray<Affine> restBones, int first)
        {
            source = s;
            this.first = first;
            bool varies = s.vary.Length == s.count;
            job = new SwingJob
            {
                up = s.up, unit = s.unit, near = s.near, restBones = restBones,
                at = Keep(s.at), boneStart = Keep(s.boneStart), bone = Keep(s.bone), boneWeight = Keep(s.boneWeight),
                order = Keep(s.order), parent = Keep(s.parent), held = Keep(s.held), region = Keep(s.region), neighbours = Keep(s.neighbours),
                limit = Keep(s.limit), wall = Keep(s.wall), hits = Keep(s.hits), hitStart = Keep(s.hitStart), limbs = Keep(s.limbs),
                vary = Keep(varies ? s.vary : new float[s.count]), hasVary = varies,
            };
        }

        public void Dispose() { foreach (var a in owned) a.Dispose(); }
    }

    // One vertex that follows guides, in character space. Its links end where those of the next one start. As in the .compute.
    struct Point { public Vector3 at; public int vertex; public Vector3 normal; public int start; }
    struct Link { public int guide; public float weight; }

    class PieceRest : IDisposable
    {
        public readonly Mesh mesh;
        public readonly bool any;
        public readonly bool fitsGraphicsCard;
        public readonly Affine fromCharacter;
        public readonly int stream, stride, atOffset, normalOffset;
        public int count; // of vertices that move
        public NativeArray<Point> points;
        public NativeArray<Link> links;
        public GraphicsBuffer pointBuffer, linkBuffer;
        readonly List<(AnimareClothData.Part part, int first)> parts = new List<(AnimareClothData.Part, int)>();
        readonly Stack<Mesh> spare = new Stack<Mesh>();
        GatherJob gather;
        JobHandle gathering;
        bool begun, ready;

        public PieceRest(Mesh mesh, string name, AnimareClothData data, GarmentRest[] garments)
        {
            this.mesh = mesh;
            for (int g = 0; g < garments.Length; g++)
                foreach (var part in data.garments[g].parts)
                    if (part.mesh == name && part.vertex.Length > 0 && part.guide.Length > 0 && part.vertex[part.vertex.Length - 1] < mesh.vertexCount) parts.Add((part, garments[g].first));
            any = parts.Count > 0;
            if (!any) return;
            fromCharacter = Affine.From(parts[0].part.meshToCharacter.inverse);
            bool hasNormals = mesh.HasVertexAttribute(VertexAttribute.Normal);
            stream = mesh.GetVertexAttributeStream(VertexAttribute.Position);
            stride = mesh.GetVertexBufferStride(stream);
            atOffset = mesh.GetVertexAttributeOffset(VertexAttribute.Position);
            normalOffset = hasNormals ? mesh.GetVertexAttributeOffset(VertexAttribute.Normal) : -1;
            fitsGraphicsCard = Plain(VertexAttribute.Position) && (!hasNormals || (Plain(VertexAttribute.Normal) && mesh.GetVertexAttributeStream(VertexAttribute.Normal) == stream));
        }

        /// <summary>True once it can be used. Until then each call does a little: call it once a frame.</summary>
        public bool Prepare(bool forGraphicsCard)
        {
            if (!ready)
            {
                if (!begun) { Gather(); return false; }
                if (!gathering.IsCompleted) return false;
                gathering.Complete();
                count = gather.count[0];
                gather.Free();
                ready = true;
            }
            if (forGraphicsCard && pointBuffer == null)
            {
                pointBuffer = new GraphicsBuffer(GraphicsBuffer.Target.Structured, count + 1, 32);
                pointBuffer.SetData(points, 0, 0, count + 1);
                linkBuffer = new GraphicsBuffer(GraphicsBuffer.Target.Structured, links.Length, 8);
                linkBuffer.SetData(links);
                return false;
            }
            return true;
        }

        public void WarmUp(int copies, bool forGraphicsCard)
        {
            while (!Prepare(forGraphicsCard)) if (begun && !ready) gathering.Complete();
            while (spare.Count < Mathf.Min(copies, MostSpare))
            {
                var own = Make();
                if (forGraphicsCard) { own.vertexBufferTarget |= GraphicsBuffer.Target.Raw; own.GetVertexBuffer(stream).Dispose(); } // sends it there
                spare.Push(own);
            }
        }

        void Gather()
        {
            begun = true;
            int vertices = 0, total = 0;
            foreach (var (part, _) in parts) { vertices += part.vertex.Length; total += part.guide.Length; }
            int all = mesh.vertexCount;
            points = new NativeArray<Point>(Mathf.Min(vertices, all) + 1, Allocator.Persistent);
            links = new NativeArray<Link>(total, Allocator.Persistent);
            gather = new GatherJob
            {
                toCharacter = Affine.From(parts[0].part.meshToCharacter), points = points, links = links,
                at = new NativeArray<Vector3>(all, Allocator.Persistent), normal = new NativeArray<Vector3>(all, Allocator.Persistent),
                next = new NativeArray<int>(all, Allocator.Persistent), count = new NativeArray<int>(1, Allocator.Persistent),
                partVertices = new NativeArray<Vector3Int>(parts.Count, Allocator.Persistent),
                vertex = new NativeArray<int>(vertices, Allocator.Persistent), start = new NativeArray<int>(vertices + parts.Count, Allocator.Persistent),
                guide = new NativeArray<int>(total, Allocator.Persistent), weight = new NativeArray<float>(total, Allocator.Persistent),
            };
            using (var now = Mesh.AcquireReadOnlyMeshData(mesh))
            {
                now[0].GetVertices(gather.at);
                if (normalOffset >= 0) now[0].GetNormals(gather.normal);
            }
            int v = 0, l = 0;
            for (int i = 0; i < parts.Count; i++)
            {
                var (part, first) = parts[i];
                gather.partVertices[i] = new Vector3Int(part.vertex.Length, first, part.guide.Length);
                NativeArray<int>.Copy(part.vertex, 0, gather.vertex, v, part.vertex.Length);
                NativeArray<int>.Copy(part.start, 0, gather.start, v + i, part.vertex.Length + 1);
                NativeArray<int>.Copy(part.guide, 0, gather.guide, l, part.guide.Length);
                NativeArray<float>.Copy(part.weight, 0, gather.weight, l, part.guide.Length);
                v += part.vertex.Length;
                l += part.guide.Length;
            }
            gathering = gather.Schedule();
        }

        bool Plain(VertexAttribute a) => mesh.GetVertexAttributeFormat(a) == VertexAttributeFormat.Float32 && mesh.GetVertexAttributeDimension(a) == 3;

        public Mesh Take()
        {
            while (spare.Count > 0) { var old = spare.Pop(); if (old != null) return old; }
            return Make();
        }

        const int MostSpare = 8;

        Mesh Make()
        {
            var own = Instantiate(mesh);
            own.name = mesh.name;
            own.hideFlags = HideFlags.HideAndDontSave;
            return own;
        }

        public void Give(Mesh own)
        {
            if (own == null) return;
            if (!ended && spare.Count < MostSpare) spare.Push(own);
            else Remove(own);
        }

        static void Remove(Mesh m) { if (Application.isPlaying) Destroy(m); else DestroyImmediate(m); }

        public void Dispose()
        {
            while (spare.Count > 0) { var m = spare.Pop(); if (m != null) Remove(m); }
            pointBuffer?.Dispose();
            linkBuffer?.Dispose();
            gathering.Complete();
            if (begun && !ready) gather.Free();
            if (points.IsCreated) { points.Dispose(); links.Dispose(); }
        }
    }

    // Puts the vertices of a mesh in order, each with the guides it follows.
#if ANIMARE_BURST
    [BurstCompile(DisableSafetyChecks = true)]
#endif
    struct GatherJob : IJob
    {
        public Affine toCharacter;
        [ReadOnly] public NativeArray<Vector3Int> partVertices; // of each part: its vertices, its first guide, its links
        [ReadOnly] public NativeArray<int> vertex, start, guide;
        [ReadOnly] public NativeArray<float> weight;
        [ReadOnly] public NativeArray<Vector3> at, normal;
        public NativeArray<int> next, count;
        public NativeArray<Point> points;
        public NativeArray<Link> links;

        public void Execute()
        {
            int from = 0;
            for (int p = 0; p < partVertices.Length; p++)
            {
                for (int i = from; i < from + partVertices[p].x; i++) next[vertex[i]] += start[i + p + 1] - start[i + p];
                from += partVertices[p].x;
            }
            int made = 0, at0 = 0;
            for (int v = 0; v < at.Length; v++)
            {
                int n = next[v];
                if (n == 0) continue;
                points[made++] = new Point { at = toCharacter.Place(at[v]), vertex = v, normal = toCharacter.Turn(normal[v]), start = at0 };
                next[v] = at0;
                at0 += n;
            }
            points[made] = new Point { start = at0 }; // where the last one ends
            count[0] = made;
            from = 0;
            int link = 0;
            for (int p = 0; p < partVertices.Length; p++)
            {
                for (int i = from; i < from + partVertices[p].x; i++)
                    for (int e = start[i + p]; e < start[i + p + 1]; e++)
                        links[next[vertex[i]]++] = new Link { guide = partVertices[p].y + guide[link + e], weight = weight[link + e] };
                from += partVertices[p].x;
                link += partVertices[p].z;
            }
        }

        public void Free()
        {
            partVertices.Dispose(); vertex.Dispose(); start.Dispose(); guide.Dispose(); weight.Dispose();
            at.Dispose(); normal.Dispose(); next.Dispose(); count.Dispose();
        }
    }

    // ---- one character ---------------------------------------------------------------------------------------------

    // Three axes and a position (a Matrix4x4 without its bottom row).
    struct Affine
    {
        public Vector3 x, y, z, t;
        public static Affine From(Matrix4x4 m) => new Affine { x = m.GetColumn(0), y = m.GetColumn(1), z = m.GetColumn(2), t = m.GetColumn(3) };
        public Vector3 Turn(Vector3 v) => x * v.x + y * v.y + z * v.z;
        public Vector3 Place(Vector3 v) => Turn(v) + t;
        public static Affine operator *(Affine a, Affine b) => new Affine { x = a.Turn(b.x), y = a.Turn(b.y), z = a.Turn(b.z), t = a.Place(b.t) };
        public void Add(Affine a, float w) { x += a.x * w; y += a.y * w; z += a.z * w; t += a.t * w; }
    }

    static class Id
    {
        public static readonly int Points = Shader.PropertyToID("_Points"), Links = Shader.PropertyToID("_Links"), Add = Shader.PropertyToID("_Add"), Out = Shader.PropertyToID("_Out"),
            Count = Shader.PropertyToID("_Count"), Stride = Shader.PropertyToID("_Stride"), At = Shader.PropertyToID("_AtOffset"), Normal = Shader.PropertyToID("_NormalOffset"),
            Blend = Shader.PropertyToID("_Blend"), X = Shader.PropertyToID("_FromX"), Y = Shader.PropertyToID("_FromY"), Z = Shader.PropertyToID("_FromZ"), T = Shader.PropertyToID("_FromT");
    }

    // A mesh of this character's own, whose moving vertices are written every frame.
    class Piece : IDisposable
    {
        public readonly SkinnedMeshRenderer renderer;
        public readonly List<Garment> garments = new List<Garment>();
        readonly PieceRest rest;
        readonly bool gpu;
        readonly Bounds bounds;
        Mesh mesh;
        GraphicsBuffer vertices;            // on the graphics card
        NativeArray<Vector3> at, normals;   // or by the processor
        JobHandle job;
        bool working, shown;

        public Piece(SkinnedMeshRenderer r, PieceRest rest, bool gpu)
        {
            renderer = r;
            this.rest = rest;
            this.gpu = gpu;
            bounds = r.localBounds;
        }

        // False: not yet, ask again next frame.
        public bool TakeMesh()
        {
            if (!rest.Prepare(gpu)) return false;
            mesh = rest.Take();
            if (gpu)
            {
                mesh.vertexBufferTarget |= GraphicsBuffer.Target.Raw;
                vertices = mesh.GetVertexBuffer(rest.stream);
            }
            else
            {
                mesh.MarkDynamic();
                at = new NativeArray<Vector3>(rest.mesh.vertices, Allocator.Persistent);
                normals = new NativeArray<Vector3>(rest.normalOffset >= 0 ? rest.mesh.normals : new Vector3[at.Length], Allocator.Persistent);
            }
            return true;
        }

        // The mesh of its own goes on once it has been written: one used before still has its last swing.
        void Wear()
        {
            shown = true;
            renderer.sharedMesh = mesh;
            // Room for the swing, so it is not hidden at the edge of the screen.
            float by = 0;
            foreach (var g in garments) by = Mathf.Max(by, g.source.range);
            var b = bounds;
            var scale = renderer.rootBone != null ? renderer.rootBone.lossyScale : renderer.transform.lossyScale;
            b.Expand(2 * by * Mathf.Max(1f, 1f / Mathf.Max(1e-3f, Mathf.Abs(scale.x))));
            renderer.localBounds = b;
        }

        public void Move(ComputeShader shader, NativeArray<Affine> add, GraphicsBuffer addBuffer, float blend)
        {
            if (gpu)
            {
                shader.SetBuffer(0, Id.Points, rest.pointBuffer);
                shader.SetBuffer(0, Id.Links, rest.linkBuffer);
                shader.SetBuffer(0, Id.Add, addBuffer);
                shader.SetBuffer(0, Id.Out, vertices);
                shader.SetInt(Id.Count, rest.count);
                shader.SetInt(Id.Stride, rest.stride);
                shader.SetInt(Id.At, rest.atOffset);
                shader.SetInt(Id.Normal, rest.normalOffset);
                shader.SetFloat(Id.Blend, blend);
                shader.SetVector(Id.X, rest.fromCharacter.x);
                shader.SetVector(Id.Y, rest.fromCharacter.y);
                shader.SetVector(Id.Z, rest.fromCharacter.z);
                shader.SetVector(Id.T, rest.fromCharacter.t);
                shader.Dispatch(0, (rest.count + 63) / 64, 1, 1);
                if (!shown) Wear();
                return;
            }
            job = new FollowJob { count = rest.count, blend = blend, fromCharacter = rest.fromCharacter, points = rest.points, links = rest.links, add = add, at = at, normals = normals }.Schedule();
            working = true;
        }

        public void Finish()
        {
            if (!working) return;
            job.Complete();
            working = false;
            const MeshUpdateFlags quick = MeshUpdateFlags.DontRecalculateBounds | MeshUpdateFlags.DontValidateIndices;
            mesh.SetVertices(at, 0, at.Length, quick);
            if (rest.normalOffset >= 0) mesh.SetNormals(normals, 0, normals.Length, quick);
            if (!shown) Wear();
        }

        public void Dispose()
        {
            job.Complete();
            if (shown && renderer != null) { renderer.sharedMesh = rest.mesh; renderer.localBounds = bounds; }
            vertices?.Dispose();
            if (at.IsCreated) { at.Dispose(); normals.Dispose(); }
            rest.Give(mesh);
        }
    }

    class Garment : IDisposable
    {
        public readonly AnimareClothData.Garment source;
        public readonly List<Piece> pieces = new List<Piece>();
        public bool active, ready;
        public JobHandle job;
        readonly int first;
        SwingJob swing;
        readonly List<IDisposable> owned = new List<IDisposable>();

        NativeArray<T> Room<T>(int n) where T : struct { var a = new NativeArray<T>(n, Allocator.Persistent); owned.Add(a); return a; }

        public Garment(GarmentRest rest)
        {
            source = rest.source;
            first = rest.first;
            swing = rest.job;
        }

        public void Use(NativeArray<Affine> add)
        {
            int n = source.count, l = source.limbs.Length;
            swing.S = Room<Affine>(n); swing.q = Room<Quaternion>(n);
            swing.target = Room<Vector3>(n); swing.before = Room<Vector3>(n); swing.p = Room<Vector3>(n); swing.v = Room<Vector3>(n);
            swing.old = Room<Vector3>(n); swing.goal = Room<Vector3>(n); swing.g = Room<Vector3>(n); swing.rest = Room<Vector3>(n);
            swing.outward = Room<Vector3>(n); swing.shared = Room<Vector3>(n); swing.limbA = Room<Vector3>(l); swing.limbB = Room<Vector3>(l);
            swing.add = add.GetSubArray(first, n);
        }

        // Its vertices go back to the pose.
        public void Clear() { for (int i = 0; i < swing.add.Length; i++) swing.add[i] = default; }

        public void Schedule(NativeArray<Affine> bones, Vector3 wind, float dt)
        {
            swing.bones = bones;
            swing.wind = wind;
            swing.dt = dt;
            swing.restart = !ready;
            swing.amount = Mathf.Clamp01(source.amount);
            swing.stiffness = source.stiffness;
            swing.drag = source.drag;
            swing.pull = Gravity * source.gravity;
            swing.carry = source.carry;
            swing.range = source.range;
            swing.together = source.together;
            swing.turnShare = source.turn;
            swing.apart = swing.hasVary ? Mathf.Clamp01(source.locks) : 0;
            job = swing.Schedule();
            ready = true;
        }

        public void Dispose()
        {
            job.Complete();
            foreach (var a in owned) a.Dispose();
        }
    }

    // The same as AnimareCloth.compute, for where that cannot be used.
#if ANIMARE_BURST
    [BurstCompile(FloatMode = FloatMode.Fast, DisableSafetyChecks = true)]
#endif
    struct FollowJob : IJob
    {
        public int count;
        public float blend;
        public Affine fromCharacter;
        [ReadOnly] public NativeArray<Point> points;
        [ReadOnly] public NativeArray<Link> links;
        [ReadOnly] public NativeArray<Affine> add;
        public NativeArray<Vector3> at, normals;

        public void Execute()
        {
            for (int i = 0; i < count; i++)
            {
                Point p = points[i];
                Vector3 move = Vector3.zero, turn = Vector3.zero;
                for (int e = p.start; e < points[i + 1].start; e++)
                {
                    Affine a = add[links[e].guide];
                    float w = links[e].weight;
                    move += a.Place(p.at) * w;
                    turn += a.Turn(p.normal) * w;
                }
                at[p.vertex] = fromCharacter.Place(p.at + move * blend);
                normals[p.vertex] = fromCharacter.Turn(p.normal + turn * blend);
            }
        }
    }

    // The same steps as gameCloth.js in Animare.
#if ANIMARE_BURST
    [BurstCompile(FloatMode = FloatMode.Fast, DisableSafetyChecks = true)]
#endif
    struct SwingJob : IJob
    {
        public Vector3 up, wind;
        public float unit, dt, amount, stiffness, drag, pull, carry, range, together, turnShare, apart;
        public int near;
        public bool restart, hasVary;
        [ReadOnly] public NativeArray<Affine> bones, restBones;
        [ReadOnly] public NativeArray<Vector3> at;
        [ReadOnly] public NativeArray<int> boneStart, bone, order, parent, held, region, neighbours, hitStart;
        [ReadOnly] public NativeArray<float> boneWeight, limit, vary, wall, hits;
        [ReadOnly] public NativeArray<AnimareClothData.Limb> limbs;
        // target / before: where the pose puts each guide now and a frame ago
        public NativeArray<Affine> S;
        [NativeDisableContainerSafetyRestriction] public NativeArray<Affine> add; // the garments of a character each write their own stretch of one array
        public NativeArray<Vector3> target, before, p, v, old, goal, g, rest, outward, shared, limbA, limbB;
        public NativeArray<Quaternion> q;
        float scale; // world units per metre

        public void Execute()
        {
            Pose();
            int n = at.Length;
            bool jump = restart;
            for (int i = 0; i < n && !jump; i++) jump = (target[i] - before[i]).magnitude > FarthestJump * scale;
            if (jump)
            {
                for (int i = 0; i < n; i++) { before[i] = p[i] = target[i]; v[i] = Vector3.zero; q[i] = Quaternion.identity; }
            }
            float time = Mathf.Min(Mathf.Max(dt, 0), MaxSteps * Step);
            if (time > 0)
            {
                int steps = Mathf.Max(1, Mathf.CeilToInt(time / Step - 0.05f));
                for (int s = 0; s < steps; s++) Advance(time / steps, (float)s / steps, (float)(s + 1) / steps);
                before.CopyFrom(target);
            }
            Write();
        }

        void Pose()
        {
            for (int i = 0; i < at.Length; i++)
            {
                Affine s = default;
                for (int e = boneStart[i]; e < boneStart[i + 1]; e++) s.Add(bones[bone[e]] * restBones[bone[e]], boneWeight[e]);
                S[i] = s;
                target[i] = s.Place(at[i]);
                Vector3 u = s.Turn(up);
                float len = u.magnitude;
                if (len < 1e-12f) len = 1;
                if (i == 0) scale = len * unit;
                outward[i] = s.Turn(new Vector3(wall[4 * i], wall[4 * i + 1], wall[4 * i + 2])) / len;
                rest[i] = u * (pull / len);
            }
            // The modelled shape already holds itself up, except along a piece that hangs down.
            for (int i = 0; i < at.Length; i++)
            {
                Vector3 r = rest[i];
                int j = parent[i];
                if (j >= 0)
                {
                    Vector3 d = target[i] - target[j];
                    float len2 = d.sqrMagnitude;
                    float along = Vector3.Dot(r, d) / (len2 > 0 ? len2 : 1);
                    if (along < 0) r -= d * along;
                }
                g[i] = wind + new Vector3(0, -pull, 0) + r;
            }
            for (int i = 0; i < limbs.Length; i++)
            {
                var l = limbs[i];
                limbA[i] = bones[l.from].t;
                limbB[i] = l.to >= 0 ? bones[l.to].t : (bones[l.from] * restBones[l.from]).Place(l.tip);
            }
        }

        void Advance(float h, float f0, float f1)
        {
            int n = at.Length;
            float k = Mathf.Max(8, 1080 * stiffness * stiffness);
            float keep = Mathf.Exp(-(2 + 32 * drag) * h);
            float ride = carry * 0.5f; // the share of the body's movement it simply goes along with
            float reach = range * scale;
            float df = (f1 - f0) / h;
            for (int i = 0; i < n; i++)
            {
                Vector3 step = target[i] - before[i];
                p[i] += step * (ride * (f1 - f0));
                old[i] = p[i];
                goal[i] = before[i] + step * f1;
            }
            for (int o = 0; o < n; o++)
            {
                int i = order[o], j = parent[i];
                if (held[i] != 0 || j < 0) { p[i] = goal[i]; q[i] = Quaternion.identity; continue; }
                // where it hangs when the one above has swung: its modelled place, turned with that one
                Vector3 hang = q[j] * (goal[i] - goal[j]);
                float own = apart > 0 ? 1 + 0.5f * apart * vary[i] : 1;
                float keepOwn = apart > 0 ? Mathf.Pow(keep, 2 - own) : keep;
                Vector3 along = (target[i] - before[i]) * (carry * (1 - ride) * df);
                v[i] = along + (v[i] - along) * keepOwn + ((p[j] + hang - p[i]) * (k * own) + g[i] * scale) * h;
                p[i] += v[i] * h;
                KeepLength(i, j, hang);
                WithinRange(i, reach);
                q[i] = Swing(hang, p[i] - p[j]) * q[j];
            }
            // neighbours share their swing, so it moves as cloth; then the body has the last word
            float mix = 1 - Mathf.Pow(1 - Mathf.Min(1, together) * 0.6f * (1 - 0.9f * apart), h / Step);
            for (int i = 0; i < n; i++) shared[i] = p[i] - goal[i];
            for (int o = 0; o < n; o++)
            {
                int i = order[o], j = parent[i];
                if (held[i] != 0 || j < 0) continue;
                Vector3 sum = Vector3.zero;
                int count = 0;
                for (int e = i * near; e < (i + 1) * near; e++) if (neighbours[e] >= 0) { sum += shared[neighbours[e]]; count++; }
                if (count > 0) p[i] += (sum / count - shared[i]) * mix;
                Vector3 hang = q[j] * (goal[i] - goal[j]);
                KeepLength(i, j, hang);
                WithinRange(i, reach);
                KeepOut(i);
                q[i] = Swing(hang, p[i] - p[j]) * q[j];
            }
            float fastest = 12 * scale;
            for (int i = 0; i < n; i++)
            {
                Vector3 s = (p[i] - old[i]) / h;
                v[i] = new Vector3(Mathf.Clamp(s.x, -fastest, fastest), Mathf.Clamp(s.y, -fastest, fastest), Mathf.Clamp(s.z, -fastest, fastest));
            }
        }

        // Cloth does not stretch: as far from the one it hangs from as the pose has it.
        void KeepLength(int i, int j, Vector3 hang)
        {
            float length = (goal[i] - goal[j]).magnitude;
            Vector3 d = p[i] - p[j];
            float now = d.magnitude;
            p[i] = p[j] + (now > 1e-9f ? d * (length / now) : hang);
        }

        void WithinRange(int i, float reach)
        {
            Vector3 d = p[i] - goal[i];
            float now = d.magnitude, max = reach * limit[i];
            if (now > max) p[i] = goal[i] + d * (max / now);
        }

        Vector3 FromLimb(int limb, Vector3 x)
        {
            Vector3 a = limbA[limb], d = limbB[limb] - a;
            float len2 = d.sqrMagnitude;
            float t = len2 > 1e-12f ? Mathf.Clamp01(Vector3.Dot(x - a, d) / len2) : 0;
            return x - a - d * t;
        }

        void KeepOut(int i)
        {
            for (int h = hitStart[i]; h < hitStart[i + 1]; h += 3)
            {
                int limb = (int)hits[h + 1];
                float want = hits[h + 2] * scale;
                Vector3 way = FromLimb(limb, p[i]);
                // On the other side of the limb, though it cannot swing far enough to have gone round: a shove or a long
                // frame threw it through. Back to the side, from where it finds its way home; else it would be pushed out in front.
                Vector3 home = FromLimb(limb, goal[i]);
                float across = Vector3.Dot(way, home), away = home.sqrMagnitude, most = range * scale * limit[i], thick = Mathf.Min(want * want, away);
                if (across < 0 && away > 1e-9f && most * most < away + thick)
                {
                    p[i] -= home * (across / away);
                    way = FromLimb(limb, p[i]);
                }
                float d = way.magnitude;
                if (d >= want) continue;
                // the pose itself may put it closer (a bent knee, crossed legs): then that is close enough
                if (region[i] == limbs[limb].region || region[i] >= 4) want = Mathf.Min(want, FromLimb(limb, goal[i]).magnitude);
                if (d >= want || d < 1e-9f) continue;
                p[i] += way * ((want - d) / d);
            }
            // the skin right next to it
            Vector3 n = outward[i];
            if (n != Vector3.zero)
            {
                float inward = -Vector3.Dot(p[i] - goal[i], n) - wall[4 * i + 3] * scale;
                if (inward > 0) p[i] += n * inward;
            }
        }

        // The shortest turn from one direction to another.
        static Quaternion Swing(Vector3 from, Vector3 to)
        {
            float l = Mathf.Sqrt(from.sqrMagnitude * to.sqrMagnitude);
            if (l < 1e-20f) return Quaternion.identity;
            Vector3 c = Vector3.Cross(from, to);
            float w = l + Vector3.Dot(from, to);
            float n = Mathf.Sqrt(c.sqrMagnitude + w * w);
            return n < 1e-6f * l ? Quaternion.identity : new Quaternion(c.x / n, c.y / n, c.z / n, w / n);
        }

        // What each guide adds to its vertices: its swing about its own place, taken back through its skinning.
        void Write()
        {
            float twist = amount * turnShare;
            for (int i = 0; i < at.Length; i++)
            {
                add[i] = default;
                if (held[i] != 0 || parent[i] < 0) continue;
                Affine s = S[i];
                Vector3 c0 = Vector3.Cross(s.y, s.z), c1 = Vector3.Cross(s.z, s.x), c2 = Vector3.Cross(s.x, s.y);
                float det = Vector3.Dot(s.x, c0);
                if (Mathf.Abs(det) < 1e-18f) continue;
                float sign = q[i].w < 0 ? -twist : twist;
                float x = q[i].x * sign, y = q[i].y * sign, z = q[i].z * sign, w = 1 - twist + q[i].w * sign;
                float len = Mathf.Sqrt(x * x + y * y + z * z + w * w);
                var turn = len > 1e-9f ? new Quaternion(x / len, y / len, z / len, w / len) : Quaternion.identity;
                Vector3 arm = s.t - target[i];
                Vector3 dx = turn * s.x - s.x, dy = turn * s.y - s.y, dz = turn * s.z - s.z;
                Vector3 dt3 = turn * arm - arm + (p[i] - target[i]) * amount;
                add[i] = new Affine { x = Back(dx, c0, c1, c2, det), y = Back(dy, c0, c1, c2, det), z = Back(dz, c0, c1, c2, det), t = Back(dt3, c0, c1, c2, det) };
            }
        }

        static Vector3 Back(Vector3 d, Vector3 c0, Vector3 c1, Vector3 c2, float det) => new Vector3(Vector3.Dot(c0, d), Vector3.Dot(c1, d), Vector3.Dot(c2, d)) / det;
    }
}
