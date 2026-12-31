// Made by Animare (Export to Unity > Add physics setup). Exporting again replaces this file.
using System;
using UnityEngine;

/// <summary>What the cloth and hair of one character are made of. Written by AnimareSetup, read by AnimareCloth.</summary>
public class AnimareClothData : ScriptableObject
{
    public string source; // which export this was made from
    public string[] bones;
    public Matrix4x4[] restBones; // character space -> bone, in the pose the model was made in
    public Garment[] garments;

    [Serializable]
    public class Garment
    {
        public string name;
        [Tooltip("The outfits it belongs to. Empty: all of them.")] public string[] outfits;

        [Header("Feel (can be changed while playing)")]
        [Range(0, 1)] public float amount = 1;
        [Range(0, 1), Tooltip("How strongly it goes back to its shape")] public float stiffness = 0.55f;
        [Range(0, 1), Tooltip("How soon it stops swinging")] public float drag = 0.4f;
        [Range(0, 2)] public float gravity = 1;
        [Range(0, 1), Tooltip("How much it moves along with the body")] public float carry = 0.7f;
        [Range(0, 1), Tooltip("Farthest it may swing, in metres")] public float range = 0.05f;
        [Range(0, 1), Tooltip("Moves as one cloth (1) or as separate strings (0)")] public float together = 0.4f;
        [Range(0, 1), Tooltip("How much the surface turns with the swing")] public float turn = 0.6f;
        [Range(0, 1), Tooltip("Hair: how differently the locks move")] public float locks;

        [HideInInspector] public float unit;
        [HideInInspector] public Vector3 up;
        [HideInInspector] public int count, near;
        [HideInInspector] public Vector3[] at;
        [HideInInspector] public int[] boneStart, bone;
        [HideInInspector] public float[] boneWeight;
        [HideInInspector] public int[] order, parent, held, region, neighbours, hitStart;
        [HideInInspector] public float[] limit, vary, wall, hits;
        [HideInInspector] public Limb[] limbs;
        [HideInInspector] public Part[] parts;
    }

    [Serializable]
    public struct Limb { public int from, to, region; public Vector3 tip; }

    /// <summary>The vertices of one mesh that follow the guides.</summary>
    [Serializable]
    public class Part
    {
        public string mesh;
        public Matrix4x4 meshToCharacter;
        public int[] vertex, start, guide;
        public float[] weight;
    }
}
